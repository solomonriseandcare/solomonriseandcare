// The core loop end to end (§0 rule 2, §19 phase 3 check, §21.3 steps 3, 6 and 7):
//
//   1. Field staff post evidence from the phone: a photo of a person who agreed to
//      photos, and a number the public site reports.
//   2. Nothing about it is public yet: not the number, not the photo (§2.2, §2.5).
//   3. A second admin approves it (§9.7; since R23 the Website editor opens only the Website).
//   4. The approved, dated data updates the project's goal ("17 of 40 people reached",
//      brief 2.3.5: approved entries only) and the public site: the public results
//      behind the Our impact figure (v_public_results) and its "As of" date, the
//      project card's photo, the project page's figure and
//      its consented photo (§5.3, §6.3).
//   5. The person withdraws their consent; once it is recorded on the consent's page, the
//      photo is gone from every public page and its address answers 404 (§9.9), while
//      the number, which is not theirs to withdraw, keeps counting.
//
// Our impact shows only metrics an admin approved for the public site; in the seed that
// is "People reached (example)" (db/seed.sql), so the project's check-in asks for it.
// The figure is read before and after and must grow by exactly the posted number, so
// the test holds whatever else the run (or the seed) has already counted.
//
// The project is built through the admin's project page (its Monthly update, the public
// number ticked in What workers report, a goal on it) and posted to by `field2`, so the
// demo seed's due check-ins and the `field` account stay as the offline spec needs
// them. Everything is waited for by app state, never by sleeping.
//
// Set-up: the phone project (Pixel 7) with a fixed GPS fix near Honiara and the
// geolocation permission granted, so the entry carries a location without a prompt.
// Three people take part: the run's admin (sets up the project and records the
// withdrawal), a second admin made by addAccount (the reviewer: nobody approves their
// own entry, §9.7) and the field2 account on the phone. The camera photo comes from
// fixtures/camera-photos.mjs (a generated camera-sized JPEG with EXIF GPS, which the
// field app removes by shrinking and re-encoding it, §10.4).
// One test in named steps, because the whole loop is one story.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signIn, testUser } from './helpers/auth.js';
import { addAccount } from './helpers/accounts.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openMenuItem, currentScreen } from './helpers/field.js';
import { addCheckin, addToFieldTeam, approveEntry, createProject, setGoal, staffSession, withdrawConsent } from './helpers/admin.js';
import { addDays, projectCard, projectCardsPath, readFigure, readProgress, siteDay } from './helpers/site.js';
import { addPhoto, fillIndicator, postAndSend } from './helpers/field-post.js';
import { cameraPhoto } from './fixtures/camera-photos.mjs';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const PUBLIC_METRIC = 'example_people_reached';
const RULE_NAME = 'Monthly photo and people reached';
const REACHED = 17;
// The project's goal on the public number (brief 2.3.5): "17 of 40 people reached".
const GOAL = 40;

/** What v_public_results says about one metric right now (§5.3). */
// v_public_results is the one place the public pages read approved numbers from, so
// asserting on it checks what every public figure will show.
async function publicResult(metricId) {
  const [row] = await query('select value::float8 as value, as_of_date, source_report_count from v_public_results where metric_definition_id = $1', [metricId]);
  return { value: row?.value ?? 0, asOf: row?.as_of_date ?? null, sources: row?.source_report_count ?? 0 };
}

test('an approved field entry updates the project card and Our impact with its date, and a withdrawn consent takes its photo off the site', async ({ page, browser, baseURL, request }) => {
  test.setTimeout(4 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });

  const tag = randomBytes(3).toString('hex');
  const projectName = `Example school ${tag} (core loop test)`;
  // An obvious placeholder, never a real person (§2.1), unique so the consent search
  // finds this record only.
  const consenter = `Example consent subject ${tag}`;
  const [{ today }] = await query('select srca_today()::text as today');
  const [metric] = await query(
    `select md.id, mv.label, md.unit
       from metric_definitions md
       join metric_definition_versions mv on mv.id = md.published_version_id
      where md.key = $1`,
    [PUBLIC_METRIC],
  );
  expect(metric, `the seed's public metric ${PUBLIC_METRIC}`).toBeTruthy();
  const fieldUser = testUser('field2');

  const admin = await staffSession(browser, 'admin', { baseURL });
  // R23: entries are reviewed by admins now; a second admin account plays the reviewer.
  addAccount('loopreviewer', { roles: ['admin'], displayName: 'Test Loop Reviewer' });
  const editor = await staffSession(browser, 'loopreviewer', { baseURL });
  try {
    let project;
    let checkinId;
    await test.step('the admin sets up a project whose check-in asks for a photo and the public number', async () => {
      project = await createProject(admin.page, {
        name: projectName,
        typeName: 'School / education',
        provinceName: 'Guadalcanal',
        areaLabel: 'Example area (test data)',
        startDate: today,
      });
      await addToFieldTeam(admin.page, project.id, fieldUser);
      // addCheckin is the old-plan shim (helpers/admin.js): it uses only `schedule`, `every`
      // and `numbers` here (a Monthly check-in, the public number ticked in What workers
      // report). The other options are left from the old plan editor and are ignored, so
      // the check-in does not itself require a photo; the step adds one anyway.
      const { ruleId } = await addCheckin(admin.page, project.id, {
        name: RULE_NAME,
        schedule: 'monthly',
        every: 1,
        firstDueDays: 0,
        endDate: addDays(today, 40),
        entryType: 'visit',
        photos: 1,
        numbers: [`${metric.label} (${metric.unit})`],
        countsTowardCompletion: true,
      });
      [{ id: checkinId }] = await query('select id from checkins where rule_id = $1 and due_date = $2', [ruleId, today]);
      // The project works toward a goal on the public number (brief 2.3.5), as its
      // Progress section saves it.
      await setGoal(admin.page, project.id, { metricId: metric.id, target: GOAL });
    });

    /** The goal as the admin's project page reads it (approved entries only). */
    const goalReads = async (value) => {
      await admin.page.goto(`/admin/projects/${project.id}`);
      await expect(admin.page.locator('#proj-goal-bar-label')).toContainText(`${value} of ${GOAL}`);
    };

    const before = await publicResult(metric.id);
    // The seed's public metric's full figure (its date, "How we count this") is on the
    // project page, checked below once the entry is approved.
    // The goal's words name the number in sentence case ("people reached").
    const what = /^.[A-Z]/.test(metric.label) ? metric.label : metric.label.charAt(0).toLowerCase() + metric.label.slice(1);
    await test.step('before: the goal reads 0, and an empty bar on its Our work page', async () => {
      await goalReads(0);
      await page.goto(await projectCardsPath(project.id));
      expect(await readProgress(projectCard(page, project.id))).toEqual({ label: `0 of ${GOAL} ${what}`, value: 0, max: GOAL });
    });

    let reportId;
    await test.step('the field app sends an entry from To do: a photo and the number', async () => {
      await signIn(page, 'field2', { next: '/field/' });
      await openFieldApp(page);
      // To do (brief §1.5): the row opens the Entry form for that check-in.
      await openMenuItem(page, 'todo');
      const row = page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${checkinId}"]`);
      await row.click();
      await expect(currentScreen(page).getByTestId('form-for')).toContainText(projectName);
      // No questions about the photo on the phone (brief §1.4): staff decide at review.
      await addPhoto(page, cameraPhoto(201));
      await fillIndicator(page, metric.id, REACHED);
      reportId = (await postAndSend(page, project.id)).id;
      await expect(page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${checkinId}"]`)).toHaveCount(0);
    });

    const [report] = await query('select status, visit_date from field_reports where id = $1', [reportId]);
    expect(report.status).toBe('pending_review');
    const [photo] = await query('select id, people_in_photo, review_status from media where report_id = $1', [reportId]);
    expect(photo).toMatchObject({ people_in_photo: 'unknown', review_status: 'pending' });
    // The one place this spec writes behind the app: the consent record a reviewer would
    // pick at review. Everything after it goes through the real pages.
    // The phone asks nothing about people in a photo any more (brief §1.4); the person's
    // consent is recorded by staff at review (brief §2.3.6). Until the review screen of
    // the redesign records it (projects lane, then 3B rewrites this step through it), the
    // record the review would make is written here, so the rest of the loop still runs.
    const [{ id: consentId }] = await query(
      `insert into consent_records (consenter_name, relationship, subject_kind, allows_photo, method, obtained_by, obtained_at, report_id)
       select $1, 'self', 'adult', true, 'verbal_recorded_by_staff', r.submitted_by, now(), r.id from field_reports r where r.id = $2
       returning id`,
      [consenter, reportId],
    );
    await query('insert into media_consents (media_id, consent_record_id) values ($1, $2)', [photo.id, consentId]);
    await query("update media set people_in_photo = 'yes' where id = $1", [photo.id]);
    const thumbUrl = `/media/${photo.id}?size=thumb`;

    // Rule (§2.2, §2.5): nothing a field worker sends is public until staff approve it.
    // The number is not in the public results, the photo's address is 404 and the goal
    // has not moved.
    await test.step('while it waits for review, nothing of it is public', async () => {
      expect(await publicResult(metric.id)).toEqual(before);
      expect((await request.get(thumbUrl)).status(), 'a photo waiting for review is not served publicly').toBe(404);
      await goalReads(0);
      await page.goto(await projectCardsPath(project.id));
      expect((await readProgress(projectCard(page, project.id))).value).toBe(0);
    });

    await test.step('a second admin approves the entry and its photo', async () => {
      await approveEntry(editor.page, { projectId: project.id, reportId, photoIds: [photo.id] });
    });

    // The data the pages must now show (§5.3): the number added once, dated by this
    // visit, which is the newest counted.
    const after = await publicResult(metric.id);
    expect(after.value).toBe(before.value + REACHED);
    expect(after.sources).toBe(before.sources + 1);
    expect(after.asOf).toBe(report.visit_date);
    const [{ total }] = await query('select public_goal_total::float8 as total from v_project_goal_progress where project_id = $1', [project.id]);
    expect(total).toBe(REACHED);

    await test.step('the goal moves, and the project card’s bar moves and shows the approved photo', async () => {
      await goalReads(REACHED);
      await page.goto(await projectCardsPath(project.id));
      const card = projectCard(page, project.id);
      expect(await readProgress(card)).toEqual({ label: `${REACHED} of ${GOAL} ${what}`, value: REACHED, max: GOAL });
      await expect(card.locator(`img[src="${thumbUrl}"]`)).toHaveCount(1);
    });

    await test.step('the project page shows the figure and the consented photo', async () => {
      await page.goto(await projectCardsPath(project.id));
      await projectCard(page, project.id).getByRole('link', { name: projectName }).click();
      await page.waitForURL((url) => url.pathname.startsWith('/projects/'));
      const own = await readFigure(page, metric.id);
      expect(own?.value).toBe(REACHED);
      // The dashboard shows the number without an "As of" date (user request, 2026-12-01).
      expect(own?.asOf).toBe('');
      // In the photo slider (the same photo is also on its field update's card below).
      const img = page.locator(`.slider__track figure[data-cms-source="media:${photo.id}"] img`);
      await expect(img).toHaveAttribute('src', thumbUrl);
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth > 0), { message: 'the photo loads' }).toBe(true);
      const res = await request.get(thumbUrl);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toMatch(/^image\/jpeg/);
    });

    await test.step('the consent’s page records the withdrawal', async () => {
      await withdrawConsent(admin.page, { consenterName: consenter, consentId, reason: 'Example: the person asked for their photo to be taken off the website.' });
    });

    // A withdrawn consent hides every photo it covers at once, everywhere, including the
    // direct /media address a visitor may have saved.
    await test.step('the photo is gone from every public page and its address answers 404', async () => {
      expect((await request.get(thumbUrl)).status()).toBe(404);
      expect((await request.get(`/media/${photo.id}`)).status()).toBe(404);
      await page.goto(await projectCardsPath(project.id));
      await expect(projectCard(page, project.id).locator(`img[src^="/media/${photo.id}"]`)).toHaveCount(0);
      await projectCard(page, project.id).getByRole('link', { name: projectName }).click();
      await page.waitForURL((url) => url.pathname.startsWith('/projects/'));
      await expect(page.locator('h1.page-hero__title')).toHaveText(projectName);
      await expect(page.locator(`[data-cms-source="media:${photo.id}"]`)).toHaveCount(0);
      await expect(page.locator(`img[src^="/media/${photo.id}"]`)).toHaveCount(0);
      // The entry's number is not the person's to withdraw: it keeps counting.
      expect((await readFigure(page, metric.id))?.value).toBe(REACHED);
    });

    // Kept for SRCA's records, hidden publicly, and audited (§9.9).
    expect(await query('select count(*)::int as n from media where id = $1 and deleted_at is null', [photo.id])).toEqual([{ n: 1 }]);
    expect(await query('select count(*)::int as n from v_media_public_usable where media_id = $1', [photo.id])).toEqual([{ n: 0 }]);
    expect(await query("select count(*)::int as n from audit_log where action = 'consent.withdraw' and entity_id = $1", [String(consentId)])).toEqual([{ n: 1 }]);
  } finally {
    await admin.close();
    await editor.close();
  }

  expect(pageErrors).toEqual([]);
});
