import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { openFieldApp, readStore, outboxCounts, waitForSyncIdle, revealTask } from './helpers/field.js';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { query, closeDb } from './helpers/db.js';

test.use({ permissions: [] });
test.afterAll(closeDb);

test('task cards group work clearly, save separate drafts offline, and open the photo picker from a tap', async ({ page, context }) => {
  test.setTimeout(180_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let projectId, otherProjectId, metricId;
  const ids = [990001, 990002, 990003, 990004, 990005];
  await page.route('**/api/field/bootstrap*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const p = body.projects[0];
    projectId = p.id; otherProjectId = body.projects[1].id;
    metricId = body.metricDefinitions.find((m) => m.key === 'attendance').id;
    const date = (days) => {
      const d = new Date(`${body.today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    p.checkins = [0, -1, -7, -30, 5].map((days, i) => ({
      id: ids[i], name: `Example monthly check ${i + 1}`, dueDate: date(days), state: days < 0 ? 'overdue' : days ? 'upcoming' : 'due',
      entryType: 'visit', photosRequired: 1, reportRequired: true, metricIds: [metricId],
    }));
    await route.fulfill({ response, json: body, headers: { ...response.headers(), etag: '"task-ui-fixture"' } });
  });
  await signIn(page, 'field', { next: '/field/' });
  await openFieldApp(page);
  // The button's visible word; its queue badge holds "0" while hidden, so the button's
  // whole text is "Sync0" (toHaveText reads hidden text too).
  await expect(page.getByTestId('sync-now').locator('[data-t="sync.label"]')).toHaveText('Sync');
  await expect(page.getByTestId('sync-badge')).toBeHidden();
  const home = page.locator('#screen-home');
  for (const [i, group] of ['now', 'lateDays', 'lateWeek', 'lateMonth', 'upcoming'].entries()) {
    await expect(home.locator(`[data-task-group="${group}"] [data-checkin-id="${ids[i]}"]`)).toContainText('Take photos and add numbers');
  }
  const groups = await home.locator('[data-task-group]').evaluateAll((els) => els.map((e) => e.dataset.taskGroup));
  expect(groups.indexOf('upcoming')).toBeLessThan(groups.indexOf('lateWeek'));
  await expect(home.locator('[data-task-group="lateWeek"]')).not.toHaveAttribute('open', '');
  await home.locator('[data-task-group="lateWeek"] > summary').click();
  await expect(home.locator('[data-task-group="lateWeek"] [data-checkin-id="990003"]')).toBeVisible();
  await home.locator('[data-task-group="lateWeek"] > summary').click();
  await expect(home.locator('[data-task-group="lateWeek"] [data-checkin-id="990003"]')).toBeHidden();
  const projects = page.getByTestId('home-project');
  await expect(home.locator(`[data-project-id="${projectId}"] [data-testid="task-count"]`)).toHaveAttribute('data-count', '5');
  await home.locator(`[data-testid="home-project"][data-project-id="${otherProjectId}"]`).click();
  await page.getByTestId('tab-home').click();
  await expect(projects.first()).toHaveAttribute('data-project-id', String(otherProjectId));
  await home.locator(`[data-testid="home-project"][data-project-id="${projectId}"]`).click();
  await expect(page.getByTestId('project-tasks')).toBeVisible();
  await expect(page.locator('#screen-project').getByTestId('post')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('project-task-cards.png'), fullPage: true });
  await waitForSyncIdle(page);
  await context.setOffline(true);
  await page.locator(`[data-testid="open-task"][data-checkin-id="${ids[0]}"]`).click();
  const screen = page.locator('#screen-project');
  // The task's own screen (with Post) replaces the list, whose cards carry progress too.
  await expect(screen.getByTestId('post')).toBeVisible();
  await expect(screen.getByTestId('task-progress').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');

  // A click must actually open a chooser; setInputFiles alone would miss the original bug.
  const chooser = page.waitForEvent('filechooser');
  await screen.getByTestId('add-photo').click();
  await (await chooser).setFiles(cameraPhoto(301));
  await page.getByTestId('consent-no-people').click();
  await screen.getByTestId(`metric-${metricId}`).fill('12');
  await screen.getByTestId('card-write').click();
  await page.locator('#write-text').fill('Checked the tank and spoke with the team.');
  await page.getByTestId('write-save').click();
  await expect(screen.getByTestId('task-progress').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
  await expect(screen.getByTestId('task-progress')).toContainText('3 of 3 steps ready');
  await expect(screen.getByTestId('update-card')).toContainText('Checked the tank and spoke with the team.');
  await expect(screen.getByTestId('update-card').getByTestId('draft-photo')).toHaveCount(1);
  await expect(screen.getByTestId('card-write')).toHaveText('Edit text');
  await page.screenshot({ path: test.info().outputPath('task-ready-offline.png'), fullPage: true });
  await screen.getByRole('link', { name: 'Back to project tasks' }).click();
  const secondTask = page.locator(`[data-testid="open-task"][data-checkin-id="${ids[1]}"]`);
  await revealTask(page, secondTask);
  await secondTask.click();
  await expect(screen.getByTestId('post')).toBeVisible();
  await expect(screen.getByTestId('draft-photo')).toHaveCount(0);
  await expect(screen.getByTestId(`metric-${metricId}`)).toHaveValue('');
  await expect(screen.getByTestId('task-progress').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  await screen.getByTestId(`metric-${metricId}`).fill('99');
  // The reverse starting order adds a photo to the same text-first update card.
  await screen.getByTestId('write').click();
  await page.getByTestId('write-text').fill('Example text-first update.');
  await page.getByTestId('write-save').click();
  const secondChooser = page.waitForEvent('filechooser');
  await screen.getByTestId('card-add-photo').click();
  await (await secondChooser).setFiles(cameraPhoto(302));
  await page.getByTestId('consent-no-people').click();
  await expect(screen.getByTestId('update-card')).toContainText('Example text-first update.');
  await expect(screen.getByTestId('update-card').getByTestId('draft-photo')).toHaveCount(1);
  await screen.getByRole('link', { name: 'Back to project tasks' }).click();
  await page.locator(`[data-testid="open-task"][data-checkin-id="${ids[0]}"]`).click();
  await expect(screen.getByTestId(`metric-${metricId}`)).toHaveValue('12');
  await expect(screen.getByTestId('draft-photo')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1');
  await expect(screen.getByTestId(`metric-${metricId}`)).toHaveValue('12');
  await expect(screen.getByTestId('draft-note')).toContainText('spoke with the team');
  const drafts = await readStore(page, 'drafts');
  expect(drafts.filter((d) => d.key.endsWith(`:checkin:${ids[0]}`))).toHaveLength(1);
  expect(drafts.filter((d) => d.key.endsWith(`:checkin:${ids[1]}`))).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a task posted offline sends once when online and leaves the to-do count', async ({ page, context }) => {
  test.setTimeout(180_000);
  await signIn(page, 'field', { next: '/field/' });
  await openFieldApp(page);
  const projects = await readStore(page, 'projects');
  const project = projects.find((p) => p.checkins.some((c) => ['due', 'overdue'].includes(c.state) && c.entryType !== 'story'));
  const checkin = project.checkins.find((c) => ['due', 'overdue'].includes(c.state) && c.entryType !== 'story');
  await waitForSyncIdle(page);
  await context.setOffline(true);
  const row = page.locator(`#screen-home [data-checkin-id="${checkin.id}"]`);
  await revealTask(page, row);
  await row.click();
  const screen = page.locator('#screen-project');
  for (let i = 0; i < checkin.photosRequired; i++) {
    const chooser = page.waitForEvent('filechooser');
    await screen.getByTestId('add-photo').click();
    await (await chooser).setFiles(cameraPhoto(320 + i));
    await page.getByTestId('consent-no-people').click();
  }
  for (const id of checkin.metricIds) await screen.getByTestId(`metric-${id}`).fill('10');
  await screen.getByTestId('write').click();
  await page.locator('#write-text').fill('Example offline task test.');
  await page.getByTestId('write-save').click();
  await screen.getByTestId('post').click();
  await expect.poll(() => outboxCounts(page)).toMatchObject({ reports: 1 });
  const [queued] = await readStore(page, 'outbox_reports');
  expect(queued.payload.checkinIds.map(String)).toEqual([String(checkin.id)]);
  await expect(screen.locator(`[data-testid="checkin"][data-checkin-id="${checkin.id}"]`)).toHaveAttribute('data-mark', 'waiting');
  await context.setOffline(false);
  await page.getByTestId('sync-now').click();
  await expect.poll(() => outboxCounts(page), { timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0 });
  expect(await query('select id from field_reports where id = $1', [queued.id])).toHaveLength(1);
  expect(await query('select checkin_id from field_report_checkins where report_id = $1', [queued.id])).toEqual([{ checkin_id: Number(checkin.id) }]);
  // "Sent · waiting for review" (strings.js).
  await expect(screen.getByTestId('post-status')).toContainText(/waiting for review/i);
});
