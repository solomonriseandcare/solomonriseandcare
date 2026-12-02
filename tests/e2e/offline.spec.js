// The client's acceptance test (§21.2 "Offline airplane-mode test", 10 entries):
//
//   1. Sign in, then go offline (context.setOffline(true)).
//   2. Make 10 posts with photos, each ticking a due check-in, from camera JPEGs that
//      carry EXIF GPS.
//   3. Reload while offline: the app opens, with the 10 posts "Saved on phone".
//   4. Go online over CDP throttling: 2000 ms latency, 50,000 bytes/s each way.
//   5. Cut the network once in the middle of a photo upload, then restore it: half of
//      the third photo's body reaches the app, then every connection drops
//      (helpers/cut-proxy.js; the browser itself can't break a request off halfway).
//   6. Assert: exactly 10 posts and the right number of photos on the server, none lost
//      or duplicated; no EXIF in the stored JPEGs; the outbox is empty; the check-ins
//      show as Waiting.
//
// The server side is read straight from the database: the admin review screen that
// would show the same thing arrives in phase 3. The app is driven only the way a
// person would (taps, the camera input, reload); everything is waited for by app state
// (IndexedDB counts, data-* attributes, request events), never by sleeping.
//
// It runs once per database: its 10 posts use up 10 of the demo seed's due check-ins,
// so a second attempt against the same run would find too few. Hence no retries here
// (and no --repeat-each); a failure is worth reading, not repeating.

import { createHash } from 'node:crypto';
import { test as base, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { startCutProxy } from './helpers/cut-proxy.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, outboxCounts, readStore, slowNetwork, waitForSyncIdle, SLOW_3G } from './helpers/field.js';
import { hasExif, jpegSize } from './helpers/jpeg.js';
import { cameraPhoto, CAMERA_SIZE, EXIF_GPS } from './fixtures/camera-photos.mjs';

const POSTS = 10;
// Where the test phone says it is (Geolocation API). The camera files' EXIF says
// somewhere else (EXIF_GPS), so a stored position copied from EXIF would show.
const PHONE_AT = { latitude: -9.43, longitude: 159.95, accuracy: 12 };
const MAX_PX = 1600; // §10.4 step 1 (field_photo_max_px default)
// The photo upload to interrupt: not the first, so the test can also show that the
// photos already sent are not sent again (§10.7 rule 5.3).
const CUT_AT = 3;

const PHOTO_PATH = /^\/api\/field\/photos\/[0-9a-f-]{36}$/;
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
 * Ten due or overdue check-ins, taken in turn from each project so the posts are spread
 * over the projects rather than all landing on one. Stories are left out: their Write
 * step asks for the story subject's consent, which is another test's subject.
 */
function pickCheckins(projects) {
  const queues = [...projects]
    .sort((a, b) => a.id - b.id)
    .map((p) =>
      (p.checkins ?? [])
        .filter((c) => (c.state === 'due' || c.state === 'overdue') && c.entryType !== 'story')
        .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.id - b.id))
        .map((c) => ({ ...c, projectId: p.id, projectName: p.name })),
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
  await test.step('make 10 posts with photos offline, each ticking a due check-in', async () => {
    for (const [i, c] of checkins.entries()) {
      await page.getByTestId('tab-home').click();
      const row = page.locator(`#screen-home [data-testid="next-update"][data-checkin-id="${c.id}"]`);
      await expect(row).toHaveAttribute('data-mark', 'todo');
      const collapsed = page.locator('details.task-group').filter({ has: row });
      if (await collapsed.count() && await collapsed.getAttribute('open') === null) await collapsed.locator('summary').click();
      await row.click();

      const screen = page.locator('#screen-project');
      await expect(screen.getByTestId('project-title')).toHaveText(c.projectName);
      await expect(screen.getByTestId(`tick-${c.id}`)).toBeChecked();
      await expect(screen.getByTestId(`type-${c.entryType}`)).toBeChecked();

      // At least one photo per post, and as many as the check-in asks for.
      const photos = Math.max(1, c.photosRequired);
      for (let k = 0; k < photos; k += 1) {
        await page.getByTestId('camera-input').setInputFiles(cameraPhoto(++photoSeq));
        const sheet = page.locator('#consent-sheet');
        // It opens once the photo is shrunk and fingerprinted (photo-worker.js).
        await expect(sheet).toBeVisible({ timeout: 15_000 });
        if (i === 0 && k === 0) {
          // One photo shows a person who agreed (§10.3 step 4), so a consent record
          // travels through the outbox too.
          await sheet.getByTestId('consent-yes').click();
          await sheet.getByTestId('consent-name').fill('Example Person');
          // Permissions start unticked (§2.5: a public use only by an explicit yes).
          await expect(sheet.getByTestId('consent-allowsPhoto')).not.toBeChecked();
          await sheet.getByTestId('consent-allowsPhoto').check();
          await sheet.getByTestId('consent-told').check();
          await sheet.getByTestId('consent-save').click();
        } else {
          await sheet.getByTestId('consent-no-people').click();
        }
        await expect(sheet).toBeHidden();
        await expect(screen.getByTestId('draft-photo')).toHaveCount(k + 1);
      }

      for (const metricId of c.metricIds ?? []) await screen.getByTestId(`metric-${metricId}`).fill(String(10 + i));

      await screen.getByTestId('write').click();
      await page.getByTestId('write-text').fill(`Example post ${i + 1} of the offline test, written with no signal.`);
      await page.getByTestId('write-save').click();
      await expect(page.locator('#write-sheet')).toBeHidden();

      await screen.getByTestId('post').click();
      await expect.poll(async () => (await outboxCounts(page)).reports, { message: `post ${i + 1} saved on the phone` }).toBe(i + 1);
      await expect(screen.getByTestId('draft-photo')).toHaveCount(0);
      await expect(screen.locator(`[data-testid="checkin"][data-checkin-id="${c.id}"]`)).toHaveAttribute('data-mark', 'waiting');
      await expect(screen.locator('[data-testid="post-item"][data-status="saved"]').first()).toBeVisible();
    }
  });

  // The phone's own record of what it must deliver: the yardstick for "nothing lost".
  const phoneReports = await readStore(page, 'outbox_reports');
  const phonePhotos = await readStore(page, 'outbox_photos');
  const phoneConsents = await readStore(page, 'outbox_consents');
  expect(phoneReports).toHaveLength(POSTS);
  expect(phonePhotos).toHaveLength(photoSeq);
  expect(phoneConsents).toHaveLength(1);
  const checkinOf = new Map(phoneReports.map((r) => [r.id, r.payload.checkinIds.map(Number)]));
  for (const c of checkins) expect([...checkinOf.values()].filter((ids) => ids.includes(Number(c.id))), `check-in ${c.id} ticked by one post`).toHaveLength(1);

  await test.step('reload while offline: the app opens with 10 posts saved on the phone', async () => {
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
      await page.getByTestId('tab-projects').click();
      await page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`).click();
      const posts = page.locator('#screen-project [data-testid="post-item"]');
      await expect(posts).toHaveCount(count);
      await expect(page.locator('#screen-project [data-testid="post-item"][data-status="saved"]')).toHaveCount(count);
      shown += count;
    }
    expect(shown).toBe(POSTS);

    expect((await readStore(page, 'outbox_reports')).map((r) => r.state)).toEqual(Array(POSTS).fill('saved'));
    expect((await readStore(page, 'outbox_photos')).map((p) => p.state)).toEqual(Array(photoSeq).fill('waiting'));
  });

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
      .toEqual({ reports: 0, photos: 0, consents: 0 });
  });

  await test.step('the phone: posts sent and waiting for review, check-ins show as Waiting', async () => {
    const history = await readStore(page, 'history');
    expect(history.map((h) => h.id).sort()).toEqual(phoneReports.map((r) => r.id).sort());
    expect(new Set(history.map((h) => h.serverStatus))).toEqual(new Set(['pending_review']));
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-count', '0');

    await page.getByTestId('tab-home').click();
    for (const c of checkins) {
      await expect(page.locator(`#screen-home [data-testid="next-update"][data-checkin-id="${c.id}"]`)).toHaveAttribute('data-mark', 'waiting');
    }
  });

  await test.step('the network log: throttled, reports first, each photo once plus the one cut', async () => {
    expect(calls.filter((c) => c.fromWorker), 'requests sent by the service worker').toEqual([]);
    // Everything went over the slow connection, the first request included.
    const finished = calls.filter((c) => typeof c.outcome === 'number');
    expect(Math.min(...finished.map((c) => c.endedAt - c.startedAt)), 'fastest field API request (ms)').toBeGreaterThanOrEqual(SLOW_3G.latency - 100);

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
    const reports = await query('select id, project_id, status, version, gps_status, gps_lat, gps_lon from field_reports where submitted_by = $1 and received_at >= $2', [field.id, onlineAt]);
    expect(reports.map((r) => r.id).sort()).toEqual(phoneReports.map((r) => r.id).sort());
    // Only meaningful while the camera files' EXIF names somewhere else.
    expect(Math.abs(EXIF_GPS.lat - PHONE_AT.latitude)).toBeGreaterThan(0.1);
    for (const r of reports) {
      expect(r.status).toBe('pending_review');
      expect(r.version).toBe(1);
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
    // The consent recorded on the phone arrived once and is tied to its photo.
    const consents = await query('select id from consent_records where obtained_by = $1 and created_at >= $2', [field.id, onlineAt]);
    expect(consents.map((c) => c.id)).toEqual(phoneConsents.map((c) => c.id));
    const peoplePhoto = phonePhotos.find((p) => p.peopleInPhoto === 'yes');
    expect(await query('select media_id, consent_record_id from media_consents where consent_record_id = $1', [consents[0].id])).toEqual([
      { media_id: peoplePhoto.id, consent_record_id: consents[0].id },
    ]);

    // Waiting on the server too: posted, not yet reviewed (§5.3 "submitted").
    const states = await query('select id, state from v_checkins where id = any($1::bigint[])', [checkins.map((c) => c.id)]);
    expect(states.map((s) => s.state)).toEqual(Array(POSTS).fill('submitted'));
  });

  expect(pageErrors).toEqual([]);
});
