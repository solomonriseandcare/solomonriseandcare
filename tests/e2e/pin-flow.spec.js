// §21.2 "Pin flow": an editor features a project that has an approved field entry,
// places it by typing coordinates, publishes, and a visitor who already has Home open
// sees the pin after the page's next poll (§7.10: every 30 s with If-None-Match), with
// no reload. The 30 s is the product's own interval and is not shortened here: the
// test waits for it, as the visitor does.
//
// The project is built for this test, as the core-loop specs build theirs: the demo
// seed's six example projects all have pins already (§7.14), so none can be featured,
// and a project only passes the public gate once it has an approved entry (§7.10). So:
//   1. the admin adds a project (published, example data, no public location yet) and
//      puts `field2` on its field team;
//   2. `field2` posts a photo of no one to it from the phone;
//   3. an editor approves the entry and the photo (§9.7), so the project has an
//      approved entry and a usable photo;
//   4. a visitor opens Home (the pin isn't there);
//   5. the editor, in Map & featured projects, features the project: the form says a
//      location is missing until coordinates are typed, rounds them to 2 decimals
//      (§9.5, §2.7), and "Published" puts it live;
//   6. the visitor's open page shows the new stop after its poll, numbered and linked
//      like every other, with the approved photo on its card (§7.10 "Photo").
// `field2` keeps the `field` account's projects untouched for the offline spec.

import { randomBytes } from 'node:crypto';
import { test, expect, devices } from '@playwright/test';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm } from './helpers/field.js';
import { addPhoto, postAndSend } from './helpers/field-post.js';
import { addToFieldTeam, approveEntry, createProject, staffSession } from './helpers/admin.js';
import { countWord, expectConnector, expectNumbersMatch, expectStop, fill, openTour, settle, tourModel } from './helpers/tour.js';
import { cameraPhoto } from './fixtures/camera-photos.mjs';

// Where the test phone says it is (the example Honiara area, §7.14); the post carries
// a location as a real one does, and GPS never blocks a post either way (§10.5).
test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const { defaultBrowserType: _browser, ...DESKTOP } = devices['Desktop Chrome'];

// §7.10 polls every 30 s. A poll can land at most 30 s after the publish, plus the
// request and a frame; anything later means the page didn't poll on time.
const POLL_MS = 30_000;
const POLL_SLACK_MS = 5_000;

const AREA = 'Example area (test data)';
// Typed with more precision than a public pin may carry, on Rennell Island: the editor
// and the server both keep 2 decimals, about 1 km (§2.7, §9.5). Away from the demo
// seed's pins (the nearest is Honiara's) and pin-approval.spec.js's, so the pins in the
// editor and on the tour never cover one another (staff a11y scans check every pin's
// target size).
const TYPED = { lat: '-11.6649', lon: '160.1951' };
const ROUNDED = { lat: -11.66, lon: 160.2 };
const SAVED_PUBLISHED = 'Saved. The public map will update for visitors within a minute.';

test('an editor features a project with an approved entry, types its location and publishes it, and an open Home page shows the pin after its next poll', async ({ page, browser, baseURL, request }) => {
  test.setTimeout(5 * 60_000);
  const problems = [];
  const watch = (p, who) => {
    p.on('pageerror', (e) => problems.push(`${who}: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error') problems.push(`${who}: ${m.text()}`);
    });
  };
  watch(page, 'phone');

  const tag = randomBytes(3).toString('hex');
  // At most 60 characters: with no card title the project's name is the card's (§9.5).
  const projectName = `Example pin ${tag} (pin flow test)`;
  const cardText = 'Example card text from the pin flow test. Not real SRCA work.';
  const [{ today }] = await query('select srca_today()::text as today');

  const admin = await staffSession(browser, 'admin', { baseURL });
  const editor = await staffSession(browser, 'editor', { baseURL });
  watch(editor.page, 'editor');
  const visitorContext = await browser.newContext({ ...DESKTOP, viewport: { width: 1440, height: 900 }, baseURL });
  const visitor = await visitorContext.newPage();
  watch(visitor, 'visitor');
  // The visitor page's own calls to the pins API, to show the pin came by polling.
  const polls = [];
  visitor.on('response', (r) => {
    if (new URL(r.url()).pathname === '/api/public/map-pins') polls.push({ at: Date.now(), status: r.status() });
  });
  try {
    let project;
    await test.step('the admin adds a project and puts a field worker on it', async () => {
      project = await createProject(admin.page, {
        name: projectName,
        typeName: 'School / education',
        provinceName: 'Rennell and Bellona',
        areaLabel: AREA,
        startDate: today,
      });
      await addToFieldTeam(admin.page, project.id, testUser('field2'));
    });
    expect(await query('select public_lat, public_lon from projects where id = $1', [project.id]), 'no public location until the pin sets one').toEqual([{ public_lat: null, public_lon: null }]);

    let reportId;
    await test.step('the field worker posts a photo to it from the phone', async () => {
      await signIn(page, 'field2', { next: '/field/' });
      await openFieldApp(page);
      // Add entry → Photos: a date and photos, nothing else (brief §1.4).
      await openForm(page, project.id, 'photos');
      await expect(page.getByTestId('title')).toHaveText('Photos');
      await addPhoto(page, cameraPhoto(301));
      reportId = (await postAndSend(page, project.id)).id;
    });
    const [photo] = await query('select id from media where report_id = $1', [reportId]);
    expect(photo, 'the photo reached the server').toBeTruthy();
    // The phone asks nothing about the people in a photo (brief §1.4); staff decide at
    // review (brief §2.3.6). Until the redesigned review screen does it (projects lane),
    // the answer review would record is written here: nobody in this example photo.
    await query("update media set people_in_photo = 'none' where id = $1", [photo.id]);

    await test.step('an editor approves the entry and its photo', async () => {
      await approveEntry(editor.page, { projectId: project.id, reportId, photoIds: [photo.id] });
    });
    expect(await query('select public_approved_report_count::int as n from v_project_progress where project_id = $1', [project.id])).toEqual([{ n: 1 }]);

    let before;
    await test.step('a visitor opens Home: the project is not on the map yet', async () => {
      await openTour(visitor);
      before = await tourModel(visitor);
      expect(before.pins.map((p) => p.title)).not.toContain(projectName);
    });
    const pageLoadedAt = await visitor.evaluate(() => performance.timeOrigin);

    let publishedAt;
    await test.step('the editor features the project, types its location and publishes it', async () => {
      const ed = editor.page;
      await ed.goto('/admin/map');
      await ed.getByRole('button', { name: 'Feature a project' }).click();
      await expect(ed.locator('#f-h')).toHaveText('Feature a project');
      // Only projects without a pin are offered (§9.5 "Feature a project").
      await ed.getByLabel('Project or business').selectOption(String(project.id));
      await ed.getByLabel('Card text').fill(cardText);
      await expect(ed.getByLabel('Card title'), 'the title defaults to the project’s name').toHaveAttribute('placeholder', projectName);

      // §9.5 validation, third in its order: no location yet.
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ed.locator('#f-err')).toHaveText('Set a location inside the Solomon Islands.');

      // §9.5 "Typed coordinates": the pin appears once both values are valid; on change
      // the values are rounded to 2 decimals and the camera re-frames.
      const lat = ed.getByLabel('Latitude', { exact: true });
      const lon = ed.getByLabel('Longitude', { exact: true });
      await lat.fill(TYPED.lat);
      await lat.press('Tab');
      await lon.fill(TYPED.lon);
      await lon.press('Tab');
      await expect(lat).toHaveValue(String(ROUNDED.lat));
      await expect(lon).toHaveValue(String(ROUNDED.lon));
      await expect(ed.locator('#apins .apin.sel'), 'the pin is on the editor’s map').toHaveCount(1);
      await expect(ed.locator('#f-prev h2'), 'the live preview is the card').toHaveText(projectName);

      await ed.getByLabel('Status').selectOption('published');
      const created = ed.waitForResponse((r) => new URL(r.url()).pathname === '/api/admin/map-pins' && r.request().method() === 'POST');
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await created).status(), 'the pin is created').toBe(201);
      publishedAt = Date.now();
      await expect(ed.locator('#toast')).toHaveText(SAVED_PUBLISHED);
      await expect(ed.locator('#alist .arow', { hasText: projectName })).toContainText(`Published · ${AREA}`);
    });

    await test.step('the server stored the pin live and the project’s public location rounded', async () => {
      const [pin] = await query(
        `select mp.id, mp.status, p.public_lat::float8 as lat, p.public_lon::float8 as lon
           from map_pins mp join projects p on p.id = mp.project_id
          where mp.project_id = $1 and mp.deleted_at is null`,
        [project.id],
      );
      expect(pin).toMatchObject({ status: 'published', lat: ROUNDED.lat, lon: ROUNDED.lon });
      expect(await query("select count(*)::int as n from audit_log where action = 'pin.publish' and entity_id = $1", [String(pin.id)])).toEqual([{ n: 1 }]);
      const res = await request.get('/api/public/map-pins');
      expect(res.status()).toBe(200);
      const feature = (await res.json()).features.find((f) => f.properties.title === projectName);
      expect(feature?.geometry.coordinates, 'the public API carries the rounded area point').toEqual([ROUNDED.lon, ROUNDED.lat]);
      expect(feature?.properties).toMatchObject({ area: AREA, desc: cardText, isExample: true });
    });

    const label = fill(before.strings['home.tour.pin_label'], { name: projectName, area: AREA });
    await test.step('the visitor’s open page shows the new pin after its next poll, without a reload', async () => {
      await expect(visitor.locator(`#pins .pin[aria-label="${label}"]`), 'the pin arrives with the next poll').toHaveCount(1, { timeout: POLL_MS + POLL_SLACK_MS + 10_000 });
      const waited = Date.now() - publishedAt;
      test.info().annotations.push({ type: 'poll', description: `the pin reached the open page ${(waited / 1000).toFixed(1)} s after publishing` });
      expect(waited, `the pin arrived ${Math.round(waited / 1000)} s after publishing`).toBeLessThanOrEqual(POLL_MS + POLL_SLACK_MS);
      expect(await visitor.evaluate(() => performance.timeOrigin), 'the same page, not a reload').toBe(pageLoadedAt);
      expect(polls.filter((p) => p.at >= publishedAt && p.status === 200), 'it came with a poll of the pins API').not.toHaveLength(0);
    });

    await test.step('the new stop is part of the tour like every other', async () => {
      const after = await tourModel(visitor);
      expect(after.n).toBe(before.n + 1);
      const i = after.pins.findIndex((p) => p.title === projectName);
      expect(i, 'the new pin joins the tour').toBeGreaterThanOrEqual(0);
      // §7.10: the lede, the pins and the rail are rebuilt with the new count.
      await expect(visitor.locator('#lede')).toHaveText(fill(after.strings['home.hero.lede'], { how_many: countWord(after.n).toLowerCase() }));
      await expect(visitor.locator('#rail button')).toHaveCount(after.n);
      // Its pin on the map takes the visitor to its stop (Home has no Featured list).
      const pin = visitor.locator('#pins .pin').nth(i);
      await expect(pin.locator('.tip')).toHaveText(projectName);
      await pin.dispatchEvent('click');
      await expectStop(visitor, after, i, 'the new project’s pin');
      await expectNumbersMatch(visitor, after, i);
      await expectConnector(visitor, after, i);
      const open = visitor.locator(`#cards .card[data-i="${i}"]`);
      await expect(open.locator('.desc')).toHaveText(cardText);
      // §7.10 "Photo": no photo chosen for the pin, so the project's newest usable field
      // photo, the one just approved, rather than the illustration.
      await expect(open.locator('figure img')).toHaveAttribute('src', new RegExp(`^/media/${photo.id}\\?`));
    });
  } finally {
    await visitorContext.close();
    await admin.close();
    await editor.close();
  }

  expect(problems, 'no script errors on any page').toEqual([]);
});
