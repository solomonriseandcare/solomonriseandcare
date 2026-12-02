// §21.2 "Check-in plan", the first half of the core loop (§0 rule 2, §21.3 steps 1-7):
//
//   1. An admin sets a school project's plan in the admin: "every month, 1 photo +
//      attendance", with the sentence builder and its live preview (§9.6).
//   2. The field app lists it in To do (brief §1.5) and on the project row ("Due" /
//      "Late"), the Entry form it opens refuses an empty entry, and sends it once the
//      number and the photo are in (brief §1.4); the entry covers the check-in.
//   3. An editor, not the person who posted it, approves it (§9.7).
//   4. The check-in shows done (field app, admin, project page) and the project's
//      progress bar moves on its Our work page and the project page (§5.3, §6.3), and
//      on the phone.
//
// The project is made for this test, through the admin, rather than borrowed from the
// demo seed: the offline spec (§21.2) needs every due check-in the seed leaves on the
// example projects, and the `field` account it uses must keep exactly those projects.
// So this spec posts as `field2`, an account on no project until the admin puts it on
// this one's field team.
//
// The check-in counts toward completion (with an end date, which a repeating
// completion check-in needs, §5.2): an on-schedule bar already counts a check-in that
// was sent and not yet reviewed (§5.3 on_schedule_pct), so only a completion bar shows
// that it is the approval, not the post, that moves the public figure (§2.2).
//
// Everything is waited for by app state (redirects, data-* attributes, IndexedDB,
// rows in the database), never by sleeping.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, readStore, openMenuItem, openProject, currentScreen } from './helpers/field.js';
import { addCheckin, addToFieldTeam, approveEntry, createProject, planCard, staffSession } from './helpers/admin.js';
import { addDays, projectCard, projectCardsPath, readProgress } from './helpers/site.js';
import { addPhoto, fillIndicator, postAndSend } from './helpers/field-post.js';
import { cameraPhoto } from './fixtures/camera-photos.mjs';

// Where the test phone says it is (an example area point, §7.14), so the post carries a
// location the way a real one does (§10.5); GPS never blocks a post either way.
test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const RULE_NAME = 'Monthly photo and attendance';

const normalize = (text) => text.replace(/\s+/g, ' ').trim();

test('a school check-in plan set in the admin reaches the phone, and its approval marks it done and moves the progress bar', async ({ page, browser, baseURL }) => {
  test.setTimeout(4 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });

  const [{ today }] = await query('select srca_today()::text as today');
  const [{ id: attendanceId }] = await query("select id from metric_definitions where key = 'attendance'");
  const fieldUser = testUser('field2');
  const projectName = `Example school ${randomBytes(3).toString('hex')} (check-in plan test)`;

  const admin = await staffSession(browser, 'admin', { baseURL });
  const editor = await staffSession(browser, 'editor', { baseURL });
  try {
    let project;
    let ruleId;
    await test.step('the admin sets "School: every month, 1 photo + attendance"', async () => {
      project = await createProject(admin.page, {
        name: projectName,
        typeName: 'School / education',
        provinceName: 'Guadalcanal',
        areaLabel: 'Example area (test data)',
        startDate: today,
      });
      await addToFieldTeam(admin.page, project.id, fieldUser);
      const rule = await addCheckin(admin.page, project.id, {
        name: RULE_NAME,
        schedule: 'monthly',
        every: 1,
        firstDueDays: 0,
        // Two monthly check-ins (today and next month) make the completion total.
        endDate: addDays(today, 40),
        entryType: 'visit',
        photos: 1,
        numbers: ['Attendance (people)'],
        overdueDays: 7,
        countsTowardCompletion: true,
        weight: 1,
      });
      ruleId = rule.ruleId;
      // §9.6's own example of the live preview.
      expect(rule.preview.sentence).toBe('Checks in monthly with a photo and attendance.');
      expect(rule.preview.fieldStaffText).toBe(`${RULE_NAME} — needs 1 photo and attendance.`);
      await expect(planCard(admin.page, ruleId)).toContainText('Checks in monthly with a photo and attendance.');
    });

    // What the plan wrote (services/checkins.js, at save time, §12).
    const checkins = await query('select id, due_date, counts_toward_completion from v_checkins where rule_id = $1 order by due_date', [ruleId]);
    expect(checkins.map((c) => c.due_date)).toEqual([today, expect.any(String)]);
    expect(checkins.every((c) => c.counts_toward_completion)).toBe(true);
    const checkinId = checkins[0].id;
    expect(await query('select state from v_checkins where id = $1', [checkinId])).toEqual([{ state: 'due' }]);

    await test.step('the public pages show the plan and an empty completion bar', async () => {
      await page.goto(await projectCardsPath(project.id));
      expect(await readProgress(projectCard(page, project.id))).toEqual({ label: '0% complete', pct: 0 });
      await projectCard(page, project.id).getByRole('link', { name: projectName }).click();
      await page.waitForURL((url) => url.pathname.startsWith('/projects/'));
      expect(await readProgress(page.locator('section[aria-labelledby="project-progress-heading"]'))).toEqual({ label: '0% complete', pct: 0 });
      // The project page is a dashboard now (user request, 2026-12-01, DECISIONS §49):
      // the plan in words is the admin's, not shown to visitors.
      await expect(page.locator(`li[data-cms-source="checkin_rule:${ruleId}"]`)).toHaveCount(0);
    });

    let reportId;
    await test.step('the field app lists the check-in in To do and sends the entry it opens', async () => {
      await signIn(page, 'field2', { next: '/field/' });
      await openFieldApp(page);
      const projectRow = page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${project.id}"]`);
      await expect(projectRow).toBeVisible();
      // Something is due on it: the row says so (brief §1.2).
      await expect(projectRow.getByTestId('project-tag')).toBeVisible();

      await openMenuItem(page, 'todo');
      const row = page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${checkinId}"]`);
      await expect(row).toContainText(projectName);
      await row.click();
      const screen = currentScreen(page);
      await expect(screen.getByTestId('form-for')).toContainText(projectName);

      // Sending an empty entry is refused on the phone, with what is missing.
      await screen.getByTestId('send').click();
      await expect(screen.getByTestId('form-problems')).not.toBeEmpty();
      expect(await readStore(page, 'outbox_reports')).toEqual([]);

      await addPhoto(page, cameraPhoto(101));
      await fillIndicator(page, attendanceId, 24);
      reportId = (await postAndSend(page, project.id)).id;
      await expect(page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${checkinId}"]`)).toHaveCount(0);
    });

    const photos = await query('select id from media where report_id = $1', [reportId]);
    expect(photos).toHaveLength(1);
    const [stored] = await query('select status, submitted_by from field_reports where id = $1', [reportId]);
    expect(stored).toEqual({ status: 'pending_review', submitted_by: fieldUser.id });
    expect(await query('select metric_definition_id, value::float8 as value from field_metric_values where report_id = $1', [reportId])).toEqual([{ metric_definition_id: attendanceId, value: 24 }]);
    expect(await query('select state from v_checkins where id = $1', [checkinId])).toEqual([{ state: 'submitted' }]);

    await test.step('waiting for review does not move the public bar', async () => {
      await page.goto(await projectCardsPath(project.id));
      expect((await readProgress(projectCard(page, project.id))).pct).toBe(0);
    });

    await test.step('an editor, not the poster, approves it', async () => {
      expect(editor.user.id).not.toBe(fieldUser.id);
      const { checkinsText } = await approveEntry(editor.page, { projectId: project.id, reportId, photoIds: photos.map((p) => p.id) });
      // §9.7: the reviewer sees each requirement ticked off ("✓ 1 photo ✓ attendance").
      expect(checkinsText).toContain(RULE_NAME);
      expect(checkinsText).not.toContain('missing');
    });

    const [{ progress_pct: approvedPct, progress_kind: kind }] = await query('select progress_kind, progress_pct from v_project_progress where project_id = $1', [project.id]);
    expect(kind).toBe('completion');
    // One of the plan's two completion check-ins is done.
    expect(approvedPct).toBe(50);
    expect(await query('select state from v_checkins where id = $1', [checkinId])).toEqual([{ state: 'done' }]);

    await test.step('the check-in shows done in the admin', async () => {
      await editor.page.goto(`/admin/projects/${project.id}/plan`);
      const doneRow = editor.page.locator('section[aria-labelledby="recent-title"] tbody tr').filter({ hasText: RULE_NAME });
      await expect(doneRow).toHaveCount(1);
      await expect(doneRow.locator('.badge')).toHaveText('Done');
    });

    await test.step('the progress bar moves on its Our work page and the project page', async () => {
      await page.goto(await projectCardsPath(project.id));
      expect(await readProgress(projectCard(page, project.id))).toEqual({ label: `${approvedPct}% complete`, pct: approvedPct });
      await projectCard(page, project.id).getByRole('link', { name: projectName }).click();
      await page.waitForURL((url) => url.pathname.startsWith('/projects/'));
      expect(await readProgress(page.locator('section[aria-labelledby="project-progress-heading"]'))).toEqual({ label: `${approvedPct}% complete`, pct: approvedPct });
      // Recent check-ins are no longer listed on the dashboard; the bar is what moves.
    });

    await test.step('the phone shows the entry approved after its next sync', async () => {
      await page.goto('/field/#projects');
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1');
      await page.getByTestId('sync-now').click();
      await openProject(page, project.id);
      await expect(page.locator(`#screen-project [data-testid="entry-card"][data-entry-id="${reportId}"]`)).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
      await openMenuItem(page, 'todo');
      await expect(page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${checkinId}"]`)).toHaveCount(0);
    });
  } finally {
    await admin.close();
    await editor.close();
  }

  expect(pageErrors).toEqual([]);
});
