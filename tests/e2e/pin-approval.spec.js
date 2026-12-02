// The pin editor's approval review (§9.5 Status "Send for approval", §8.5 approval, §9.3
// Approvals, §4 note 1), end to end:
//
//   1. Setup as pin-flow.spec.js does it: the admin adds a project and puts `field2` on
//      its field team, `field2` posts a note to it from the phone, and an editor
//      approves the entry, so the project may go on the public map (§7.10).
//   2. The admin turns on Settings → "Require approval before publishing".
//   3. A visitor opens Home: the project is not on the map.
//   4. The editor features the project. "Published" is not offered (§9.5 "Published
//      appears only for roles that may publish"); they choose "Send for approval".
//      Nothing changes publicly.
//   5. The admin opens it from Approvals ("Map pins sent for approval"): the review
//      (#f-review) shows the card that was sent, and the admin sends it back with a note.
//   6. The editor opens the pin, reads the note (#f-status-note), changes the card text
//      as asked and sends it again.
//   7. The admin opens it from Approvals again and approves it.
//   8. The visitor's open Home page shows the pin, with the corrected card text, after
//      its next 30 s poll (§7.10), without a reload.
// Finally (also after a failure) the admin turns the setting off again, through the
// same Settings page, so later specs see the seed's default (approval off).

import { randomBytes } from 'node:crypto';
import { test, expect, devices } from '@playwright/test';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openNewUpdate } from './helpers/field.js';
import { postAndSend } from './helpers/field-post.js';
import { addToFieldTeam, approveEntry, createProject, staffSession } from './helpers/admin.js';
import { fill, openTour, tourModel } from './helpers/tour.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const { defaultBrowserType: _browser, ...DESKTOP } = devices['Desktop Chrome'];

const POLL_MS = 30_000;
const POLL_SLACK_MS = 5_000;
const AREA = 'Example area (pin approval test)';
// On Choiseul, well away from the demo seed's pins and pin-flow.spec.js's, so the
// pins in the editor and on the tour never cover one another (staff a11y scans check
// every pin's target size).
const LOCATION = { lat: '-7.05', lon: '156.95' };
const SENT_FOR_APPROVAL = 'Sent for approval.';

/**
 * Admin → Settings: tick or untick "Require approval before publishing" and save.
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function requireApproval(page, on) {
  await page.goto('/admin/settings');
  const box = page.locator('#setting-require_publish_approval');
  await box.setChecked(on);
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForURL((url) => url.pathname === '/admin/settings');
  await expect(page.locator('.toast--error')).toHaveCount(0);
  if (on) await expect(page.locator('#setting-require_publish_approval')).toBeChecked();
  else await expect(page.locator('#setting-require_publish_approval')).not.toBeChecked();
  const [row] = await query("select value from settings where key = 'require_publish_approval'");
  expect(row.value, 'the setting is stored').toBe(on);
}

/**
 * Approvals (§9.3) → "Map pins sent for approval" → Review, which opens the pin in the
 * editor with its review (/admin/map?pin=<id>).
 * @param {import('@playwright/test').Page} page
 * @param {number} pinId
 * @param {string} title
 */
async function openFromApprovals(page, pinId, title) {
  await page.goto('/admin/approvals');
  const section = page.locator('section[data-approvals-section="map_pins"]');
  const row = section.locator('tbody tr', { has: page.locator(`a[href="/admin/map?pin=${pinId}"]`) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`Map pin: ${title}`);
  await expect(row).toContainText('Sent for approval');
  await expect(row).toContainText(testUser('editor').displayName);
  await row.getByRole('link', { name: /^Review/ }).click();
  await page.waitForURL((url) => url.pathname === '/admin/map' && url.searchParams.get('pin') === String(pinId));
  const review = page.locator('#f-review');
  await expect(review).toBeVisible();
  await expect(page.locator('#f-review-h')).toHaveText('Waiting for your approval');
  await expect(page.locator('#f-review-h')).toBeFocused();
  return review;
}

test('an editor sends a pin for approval, an admin sends it back with a note, the editor resends it, the admin approves, and an open Home page shows it after its next poll', async ({ page, browser, baseURL, request }) => {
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
  const projectName = `Example pin ${tag} (approval test)`;
  const firstText = 'Example card text sent for approval. Not real SRCA work.';
  const note = `Please say what the project does in the card text (${tag}).`;
  const fixedText = 'Example card text after the admin’s note: lessons for the whole village. Not real SRCA work.';
  const [{ today }] = await query('select srca_today()::text as today');

  const admin = await staffSession(browser, 'admin', { baseURL });
  const editor = await staffSession(browser, 'editor', { baseURL });
  watch(admin.page, 'admin');
  watch(editor.page, 'editor');
  const visitorContext = await browser.newContext({ ...DESKTOP, viewport: { width: 1440, height: 900 }, baseURL });
  const visitor = await visitorContext.newPage();
  watch(visitor, 'visitor');
  const publicPin = async () => {
    const res = await request.get('/api/public/map-pins');
    expect(res.status()).toBe(200);
    return (await res.json()).features.find((f) => f.properties.title === projectName) ?? null;
  };

  let approvalTurnedOn = false;
  try {
    let project;
    await test.step('setup: a project with an approved field entry', async () => {
      project = await createProject(admin.page, { name: projectName, typeName: 'School / education', provinceName: 'Choiseul', areaLabel: AREA, startDate: today });
      await addToFieldTeam(admin.page, project.id, testUser('field2'));
      await signIn(page, 'field2', { next: '/field/' });
      await openFieldApp(page);
      await page.locator(`#screen-home [data-testid="home-project"][data-project-id="${project.id}"]`).click();
      const screen = page.locator('#screen-project');
      await expect(screen.getByTestId('project-title')).toHaveText(projectName);
      await openNewUpdate(page);
      await screen.getByTestId('write').click();
      await page.getByTestId('write-text').fill('Example visit note from the pin approval test.');
      await page.getByTestId('write-save').click();
      await expect(page.locator('#write-sheet')).toBeHidden();
      const sent = await postAndSend(page, project.id);
      await approveEntry(editor.page, { projectId: project.id, reportId: sent.id });
      expect(await query('select public_approved_report_count::int as n from v_project_progress where project_id = $1', [project.id])).toEqual([{ n: 1 }]);
    });

    await test.step('the admin turns on "Require approval before publishing"', async () => {
      approvalTurnedOn = true;
      await requireApproval(admin.page, true);
    });

    let before;
    await test.step('a visitor opens Home: the project is not on the map', async () => {
      await openTour(visitor);
      before = await tourModel(visitor);
      expect(before.pins.map((p) => p.title)).not.toContain(projectName);
    });
    const pageLoadedAt = await visitor.evaluate(() => performance.timeOrigin);

    let pinId;
    await test.step('the editor features the project and, with Published not offered, sends it for approval', async () => {
      const ed = editor.page;
      await ed.goto('/admin/map');
      await ed.getByRole('button', { name: 'Feature a project' }).click();
      await ed.getByLabel('Project or business').selectOption(String(project.id));
      await ed.getByLabel('Card text').fill(firstText);
      const lat = ed.getByLabel('Latitude', { exact: true });
      const lon = ed.getByLabel('Longitude', { exact: true });
      await lat.fill(LOCATION.lat);
      await lat.press('Tab');
      await lon.fill(LOCATION.lon);
      await lon.press('Tab');
      const status = ed.getByLabel('Status');
      await expect(status.locator('option')).toHaveText(['Draft: hidden from the public map', 'Send for approval', 'Withdrawn: removed from the public map']);
      await status.selectOption('in_review');
      const created = ed.waitForResponse((r) => new URL(r.url()).pathname === '/api/admin/map-pins' && r.request().method() === 'POST');
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      const res = await created;
      expect(res.status()).toBe(201);
      pinId = (await res.json()).pin.id;
      await expect(ed.locator('#toast')).toHaveText(SENT_FOR_APPROVAL);
      await expect(ed.locator('#alist .arow', { hasText: projectName })).toContainText(`Waiting for approval · ${AREA}`);
      const [pin] = await query('select status, approval_requested_by, approval_requested_at is not null as waiting, published_version_id from map_pins where id = $1', [pinId]);
      expect(pin).toMatchObject({ status: 'in_review', approval_requested_by: editor.user.id, waiting: true, published_version_id: null });
      expect(await publicPin(), 'nothing is public while it waits').toBeNull();
    });

    await test.step('the admin opens it from Approvals and sends it back with a note', async () => {
      const a = admin.page;
      const review = await openFromApprovals(a, pinId, projectName);
      await expect(review.locator('#f-sent')).toContainText(firstText);
      await expect(review.locator('#f-live')).toContainText('Not on the public map now.');
      // Send back needs a note (said before the trip to the server).
      await a.locator('#f-sendback').click();
      await expect(a.locator('#f-review-err')).toHaveText('Write a short note so the editor knows what to change.');
      await a.locator('#f-note').fill(note);
      const sentBack = a.waitForResponse((r) => new URL(r.url()).pathname.startsWith(`/api/admin/map-pins/${pinId}/`) && r.request().method() === 'POST');
      await a.locator('#f-sendback').click();
      expect((await sentBack).status()).toBe(200);
      await expect(a.locator('#toast')).toHaveText('Sent back with your note. The editor sees it when they open this pin.');
      const [pin] = await query('select status, approval_note, approval_requested_at from map_pins where id = $1', [pinId]);
      expect(pin).toEqual({ status: 'draft', approval_note: note, approval_requested_at: null });
      await a.goto('/admin/approvals');
      await expect(a.locator(`section[data-approvals-section="map_pins"] a[href="/admin/map?pin=${pinId}"]`), 'no longer waiting').toHaveCount(0);
      expect(await publicPin()).toBeNull();
    });

    await test.step('the editor reads the note, changes the card text and sends it again', async () => {
      const ed = editor.page;
      await ed.goto('/admin/map');
      const row = ed.locator(`#alist [data-edit="${pinId}"]`);
      await expect(row).toContainText('Sent back with a note. Open it to read the note.');
      await row.click();
      const statusNote = ed.locator('#f-status-note');
      await expect(statusNote).toBeVisible();
      await expect(statusNote).toHaveText(`An admin sent this back with a note: “${note}”`);
      await expect(ed.locator('#f-review'), 'the review is for admins').toBeHidden();
      await ed.getByLabel('Card text').fill(fixedText);
      await ed.getByLabel('Status').selectOption('in_review');
      const saved = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/admin/map-pins/${pinId}` && r.request().method() === 'PATCH');
      await ed.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(ed.locator('#toast')).toHaveText(SENT_FOR_APPROVAL);
      const [pin] = await query('select status, approval_note, approval_requested_at is not null as waiting from map_pins where id = $1', [pinId]);
      expect(pin).toEqual({ status: 'in_review', approval_note: null, waiting: true });
      expect(await publicPin()).toBeNull();
    });

    let approvedAt;
    await test.step('the admin opens it from Approvals again and approves it', async () => {
      const a = admin.page;
      const review = await openFromApprovals(a, pinId, projectName);
      await expect(review.locator('#f-sent')).toContainText(fixedText);
      await a.locator('#f-approve').click();
      await expect(a.locator('#toast')).toHaveText('Approved. The public map will update for visitors within a minute.');
      approvedAt = Date.now();
      const [pin] = await query('select status, approval_requested_at, published_version_id is not null as live from map_pins where id = $1', [pinId]);
      expect(pin).toEqual({ status: 'published', approval_requested_at: null, live: true });
      expect(await query("select count(*)::int as n from audit_log where action in ('pin.request_approval', 'pin.send_back', 'pin.publish') and entity_id = $1", [String(pinId)])).toEqual([{ n: 4 }]);
      const feature = await publicPin();
      expect(feature?.properties.desc, 'the public API carries the approved card').toBe(fixedText);
      expect(feature?.geometry.coordinates).toEqual([Number(LOCATION.lon), Number(LOCATION.lat)]);
    });

    await test.step('the visitor’s open Home page shows the pin after its next poll, without a reload', async () => {
      const label = fill(before.strings['home.tour.pin_label'], { name: projectName, area: AREA });
      await expect(visitor.locator(`#pins .pin[aria-label="${label}"]`)).toHaveCount(1, { timeout: POLL_MS + POLL_SLACK_MS + 10_000 });
      const waited = Date.now() - approvedAt;
      expect(waited, `the pin arrived ${Math.round(waited / 1000)} s after approval`).toBeLessThanOrEqual(POLL_MS + POLL_SLACK_MS);
      expect(await visitor.evaluate(() => performance.timeOrigin), 'the same page, not a reload').toBe(pageLoadedAt);
      const after = await tourModel(visitor);
      expect(after.n).toBe(before.n + 1);
      const i = after.pins.findIndex((p) => p.title === projectName);
      await expect(visitor.locator(`#cards .card[data-i="${i}"] .desc`)).toHaveText(fixedText);
    });
  } finally {
    if (approvalTurnedOn) await requireApproval(admin.page, false);
    await visitorContext.close();
    await admin.close();
    await editor.close();
  }

  expect(problems, 'no script errors on any page').toEqual([]);
});
