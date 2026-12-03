// Projects → To review in a real browser (brief 2.3.6): Send back opens its required
// "Why are you sending it back?" box and refuses an empty reason before anything is
// sent; "+ Record new consent" opens a dialog (Escape puts the picker back and returns
// focus), saves the record and selects it; Approve then makes the photo public with
// that consent. axe at desktop width with the panel and the dialog open.
//
// Set-up: two entries are posted through the real field API (/api/field/reports and
// the photo PUT) as the `field` test account, with the clean fixture JPEG and thumbnail,
// so the review screen gets exactly what a phone would send. A second admin account
// reviews them, because nobody approves their own entry (§9.7).
// Why it matters: a photo with people in it may reach the website only with a recorded
// consent (§9.9). The review screen fails closed: Website starts on No, and Approve is
// refused while "People: Yes" has no consent chosen.

import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { staffSession } from './helpers/admin.js';
import { signIn, testUser } from './helpers/auth.js';
import { seriousViolations, lines } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

const PHOTO = readFileSync(new URL('../fixtures/photo-clean.jpg', import.meta.url));
const THUMB = readFileSync(new URL('../fixtures/thumb-clean.jpg', import.meta.url));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Two entries from the field account's phone (the field API, as the app sends them); the second with a photo. */
// The X-SRCA-Client header is required on every field API call (middleware/auth.js);
// a custom header is also what lets the JSON calls pass the CSRF check. The visit date
// is the UTC day, which is never later than the server's Solomon Islands day.
async function postEntries(browser, baseURL) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const field = await signIn(page, 'field');
  const projectId = testUser('field').projectIds?.[0] ?? (await query('select project_id from project_assignments where user_id = $1 order by project_id limit 1', [field.id]))[0].project_id;
  const today = new Date().toISOString().slice(0, 10);
  const headers = { 'X-SRCA-Client': 'field' };
  const entry = (extra) => ({
    id: randomUUID(),
    projectId,
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: 'Example e2e visit for the review card.',
    checkinIds: [],
    metrics: {},
    gps: { status: 'skipped' },
    consentIds: [],
    photoIds: [],
    appVersion: 'e2e',
    ...extra,
  });
  const a = entry({ note: 'Example e2e entry to send back.' });
  expect((await page.request.post('/api/field/reports', { headers, data: a })).status()).toBe(201);
  const photoId = randomUUID();
  const b = entry({ note: 'Example e2e entry with a photo of people.', photoIds: [photoId] });
  expect((await page.request.post('/api/field/reports', { headers, data: b })).status()).toBe(201);
  const put = await page.request.put(`/api/field/photos/${photoId}`, {
    headers,
    multipart: {
      photo: { name: `${photoId}.jpg`, mimeType: 'image/jpeg', buffer: PHOTO },
      thumb: { name: `${photoId}-t.jpg`, mimeType: 'image/jpeg', buffer: THUMB },
      meta: JSON.stringify({ reportId: b.id, sha256: sha(PHOTO), peopleInPhoto: 'unknown', keepInternal: false, consentIds: [] }),
    },
  });
  expect(put.status()).toBe(201);
  await context.close();
  return { projectId, sendBackId: a.id, approveId: b.id, photoId };
}

test('send back needs a reason; record a consent from the card; approve with it', async ({ browser, baseURL }) => {
  test.slow();
  const { projectId, sendBackId, approveId, photoId } = await postEntries(browser, baseURL);
  // R23: entries are reviewed by admins now (the Website editor opens only the Website).
  addAccount('entryreviewer', { roles: ['admin'], displayName: 'Test Entry Reviewer' });
  const editor = await staffSession(browser, 'entryreviewer', { baseURL });
  const page = editor.page;
  try {
    await page.goto(`/admin/projects/review?project=${projectId}`);

    // A worker who gets an entry back must be told why, so the reason is required; the
    // check runs in the page first (focus, aria-invalid) and again on the server.
    // Send back: the box opens, an empty reason is caught in the page.
    const first = page.locator(`#entry-${sendBackId}`);
    const toggle = first.locator('[data-sendback-toggle]');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const reason = first.getByLabel(/Why are you sending it back/);
    await expect(reason).toBeFocused();
    await first.locator('[data-sendback-form] button[type="submit"]').click();
    await expect(first.locator('[data-sendback-error]')).toHaveText(/Write why you are sending it back/);
    await expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(lines(await seriousViolations(page)), 'axe with the Send back box open').toEqual([]);
    await reason.fill('Example: please add the number of children.');
    await first.locator('[data-sendback-form] button[type="submit"]').click();
    await page.waitForLoadState();
    await expect(page.locator(`#entry-${sendBackId}`)).toHaveCount(0);
    expect((await query('select status, review_comment from field_reports where id = $1', [sendBackId]))[0]).toEqual({ status: 'needs_changes', review_comment: 'Example: please add the number of children.' });

    // The photo: people shown, so a consent is needed; record one in the dialog.
    const card = page.locator(`#entry-${approveId}`);
    const photo = card.locator(`[data-photo-id="${photoId}"]`);
    // The worker did not say whether people are in it, so Website starts on No (fail closed).
    await photo.locator('[data-website] label', { hasText: /^OK$/ }).click();
    await photo.locator('[data-people] label', { hasText: /^Yes$/ }).click();
    const picker = photo.locator('select[data-consent-select]');
    await expect(picker).toBeVisible();
    await card.locator('[data-approve]').click();
    await expect(photo.locator('[data-photo-error]')).toHaveText(/choose the consent that covers the people in it/i);
    await expect(page).toHaveURL(/\/admin\/projects\/review/);

    // The "+ Record new consent" option opens a dialog. Escape cancels it: the picker goes
    // back to empty (not to the special option) and gets focus back.
    await picker.selectOption('__new');
    const dialog = page.locator('#consent-dialog');
    await expect(dialog).toBeVisible();
    expect(lines(await seriousViolations(page)), 'axe with the consent dialog open').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(picker).toHaveValue('');
    await expect(picker).toBeFocused();

    await picker.selectOption('__new');
    await dialog.getByLabel(/Who agreed/).fill('Example e2e consenter');
    await dialog.getByRole('button', { name: 'Save consent' }).click();
    await expect(dialog).toBeHidden();
    await expect(picker.locator('option:checked')).toHaveText(/Example e2e consenter \(Adult\) · photos allowed/);

    await card.locator('[data-approve]').click();
    await page.waitForLoadState();
    await expect(page.locator(`#entry-${approveId}`)).toHaveCount(0);
    const [m] = await query('select review_status, people_in_photo from media where id = $1', [photoId]);
    expect(m).toEqual({ review_status: 'approved', people_in_photo: 'yes' });
    const usable = await query('select 1 from v_media_public_usable where media_id = $1', [photoId]);
    expect(usable.length).toBe(1);
    const linked = await query('select c.consenter_name, c.report_id from media_consents mc join consent_records c on c.id = mc.consent_record_id where mc.media_id = $1', [photoId]);
    expect(linked).toEqual([{ consenter_name: 'Example e2e consenter', report_id: approveId }]);
  } finally {
    await editor.close();
  }
});
