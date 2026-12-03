// Overnight sweep, area projects-ui: regressions only a browser shows.
//   1. To review with All projects: a consent recorded from one project's card is added
//      to that project's photo pickers only, never to another project's (the server
//      would refuse it there with consent_other_project).
//   2. A project's Field team with "+ Add team member" closed: Remove keeps keyboard
//      focus on the page (the next member's button, or the summary), not on <body>
//      (WCAG 2.4.3).

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { addToFieldTeam, createProject, staffSession } from './helpers/admin.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

const PHOTO = readFileSync(new URL('../fixtures/photo-clean.jpg', import.meta.url));
const THUMB = readFileSync(new URL('../fixtures/thumb-clean.jpg', import.meta.url));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** One waiting entry with one photo on each of two of the field account's projects (the field API, as the phone sends them). */
async function entriesOnTwoProjects(browser, baseURL) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const field = await signIn(page, 'field');
  const projects = (await query('select project_id from project_assignments where user_id = $1 order by project_id limit 2', [field.id])).map((r) => r.project_id);
  expect(projects.length, 'the field account is on two projects').toBe(2);
  const headers = { 'X-SRCA-Client': 'field' };
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  for (const projectId of projects) {
    const id = randomUUID();
    const photoId = randomUUID();
    const entry = {
      id,
      projectId,
      entryType: 'visit',
      visitDate: today,
      deviceCreatedAt: new Date().toISOString(),
      note: 'Example e2e visit with a photo of people.',
      checkinIds: [],
      metrics: {},
      gps: { status: 'skipped' },
      consentIds: [],
      photoIds: [photoId],
      appVersion: 'e2e',
    };
    expect((await page.request.post('/api/field/reports', { headers, data: entry })).status()).toBe(201);
    const put = await page.request.put(`/api/field/photos/${photoId}`, {
      headers,
      multipart: {
        photo: { name: `${photoId}.jpg`, mimeType: 'image/jpeg', buffer: PHOTO },
        thumb: { name: `${photoId}-t.jpg`, mimeType: 'image/jpeg', buffer: THUMB },
        meta: JSON.stringify({ reportId: id, sha256: sha(PHOTO), peopleInPhoto: 'unknown', keepInternal: false, consentIds: [] }),
      },
    });
    expect(put.status()).toBe(201);
    out.push({ projectId, reportId: id, photoId });
  }
  await context.close();
  return out;
}

test('To review, All projects: a consent recorded on one project’s card is offered only on that project’s cards', async ({ browser, baseURL }) => {
  test.slow();
  const [a, b] = await entriesOnTwoProjects(browser, baseURL);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    await page.goto('/admin/projects/review');
    const cardA = page.locator(`#entry-${a.reportId}`);
    const cardB = page.locator(`#entry-${b.reportId}`);
    await expect(cardA).toBeVisible();
    await expect(cardB).toBeVisible();
    const photoA = cardA.locator(`[data-photo-id="${a.photoId}"]`);
    await photoA.locator('[data-website] label', { hasText: /^OK$/ }).click();
    await photoA.locator('[data-people] label', { hasText: /^Yes$/ }).click();
    const pickerA = photoA.locator('select[data-consent-select]');
    await pickerA.selectOption('__new');
    const dialog = page.locator('#consent-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/Who agreed/).fill('Example sweep consenter');
    await dialog.getByRole('button', { name: 'Save consent' }).click();
    await expect(dialog).toBeHidden();
    await expect(pickerA.locator('option:checked')).toHaveText(/Example sweep consenter/);

    const [c] = await query('select id, report_id from consent_records where consenter_name = $1', ['Example sweep consenter']);
    expect(c.report_id).toBe(a.reportId);
    const pickerB = cardB.locator(`[data-photo-id="${b.photoId}"] select[data-consent-select]`);
    await expect(pickerB.locator(`option[value="${c.id}"]`), 'not offered on the other project’s card').toHaveCount(0);
  } finally {
    await admin.close();
  }
});

test('Field team, picker closed: Remove keeps focus on the page', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createProject(page, { name: `Team focus e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    await addToFieldTeam(page, id, testUser('field'));
    await addToFieldTeam(page, id, testUser('field2'));
    await page.goto(`/admin/projects/${id}`);
    const picker = page.locator('[data-team-picker]');
    await expect(picker).not.toHaveAttribute('open', '');
    const members = page.locator('[data-team-list] > li');
    await expect(members).toHaveCount(2);
    const second = await members.nth(1).getAttribute('data-member');

    // The first member's Remove: focus moves to the second member's button.
    await members.first().locator('[data-team-move]').focus();
    await page.keyboard.press('Enter');
    await expect(members).toHaveCount(1);
    await expect(page.locator('[data-team-live]')).toContainText('Removed');
    await expect(page.locator(`[data-team-list] li[data-member="${second}"] [data-team-move]`)).toBeFocused();

    // The last member's Remove: nobody is left, so focus goes to "+ Add team member".
    await page.keyboard.press('Enter');
    await expect(members).toHaveCount(0);
    await expect(picker.locator('summary')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
  } finally {
    await admin.close();
  }
});
