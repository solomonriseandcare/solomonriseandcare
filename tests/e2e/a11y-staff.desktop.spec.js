// axe, target size and focus on the staff admin at desktop size (§16 "the main admin
// and field screens", §21.2 "Accessibility", §22 "no serious or critical axe
// violations"). The phone-sized admin and the field app are in a11y-staff.spec.js.
//
// Three people walk the admin the way they would use it: an admin, an editor and a
// viewer (§4) each start at /admin and follow every link the screens show them, one
// screen of each kind (helpers/axe.js walkAdmin): every top bar area and every
// contextual menu entry (DECISIONS §60), so a new screen is covered as soon as a menu
// links to it, each area's
// lists, tabs and detail pages, and every confirmation page ("Delete", "Disable
// account", "Withdraw"), which a GET only shows. On each screen:
//   - axe (WCAG 2.0/2.1/2.2 A and AA rules): no serious or critical violations; the
//     moderate and minor ones are attached to the test as axe-minor.json, for
//     docs/ACCESSIBILITY.md;
//   - target size: every visible control at least 24×24 px, after WCAG 2.5.8's
//     inline, label and spacing exceptions (helpers/axe.js smallTargets);
//   - focus: Tab through the whole screen; every stop shows a ring that differs from
//     its unfocused look (2.4.7), and none is covered or left off screen (2.4.11). On
//     every screen of the admin's walk; on the top bar areas of the editor's and the
//     viewer's, whose other screens are the same templates with fewer controls.
//
// Then the states a walk can't reach by links: the Website editor's panel on a text
// part and a picture part, a list open (with its Move up and Move down buttons, 2.5.7),
// the Preview at phone width, Accountability's documents and Projects on the website
// (brief §2.4), a field entry with photos, an entry with two versions to choose from
// (the phone's fix arrived after a staff edit), forms the server sent back with errors, the
// blocked-delete message on the Data screen, the 403 a field account gets at /admin,
// and every sign-in page (/login with an error, /mfa, /mfa/recovery, /invite,
// /invite/:token, MFA set-up and the recovery codes), with their autocomplete tokens
// and a sign-in done entirely by pasting (3.3.8).
//
// Set-up: the desktop project, the run's admin and editor test accounts, plus accounts
// this spec makes for itself (a viewer, a field poster, a paste tester) so the shared
// demo accounts stay as other specs expect. The admin's walk visits real confirmation
// pages with GET only, so nothing is deleted or disabled by looking at them.

import { execFileSync } from 'node:child_process';
import { test, expect, devices } from '@playwright/test';
import { generateSync } from 'otplib';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, createProject, staffSession } from './helpers/admin.js';
import { scanLog, smallTargets, tabThrough, walkAdmin } from './helpers/axe.js';
import { freshCode, signIn, testUser } from './helpers/auth.js';
import { closeDb, query } from './helpers/db.js';
import { openFieldApp, openForm, outboxCounts, currentScreen } from './helpers/field.js';
import { postAndSend } from './helpers/field-post.js';

test.afterAll(closeDb);

/**
 * Every check on the screen as it is now. Returns problems as lines, so one
 * `expect(problems).toEqual([])` at the end names every screen and element at once.
 * @param {import('@playwright/test').Page} page
 * @param {ReturnType<typeof scanLog>} log
 * @param {string} label
 * @param {{focus?: boolean}} [opts] focus: false skips the Tab walk (a state that Tab
 *   would change, such as a dialog that closes when focus leaves it)
 */
async function checkScreen(page, log, label, { focus = true } = {}) {
  const problems = await log.scan(page, label);
  for (const t of await smallTargets(page)) problems.push(`${label}: target smaller than 24×24 px: ${t}`);
  if (focus) {
    const walk = await tabThrough(page);
    for (const n of walk.noIndicator) problems.push(`${label}: no visible focus indicator on ${n}`);
    for (const n of walk.hidden) problems.push(`${label}: focused element hidden: ${n}`);
    for (const n of walk.unreached) problems.push(`${label}: never reached with Tab: ${n}`);
  }
  return problems;
}

/**
 * Walk the admin as one person and check every screen. focusAll: false tabs through
 * the top bar areas only (axe and target size still run everywhere): an editor's and a
 * viewer's screens are the admin's templates with fewer controls, and the admin's walk
 * has already tabbed through every one of them.
 */
async function walkAs(page, role, testInfo, { focusAll = true, first = [] } = {}) {
  const log = scanLog(testInfo);
  const problems = [];
  await page.goto('/admin');
  const areas = await page.locator('[data-admin-area]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  const visited = await walkAdmin(
    page,
    async (path, status) => {
      if (status !== 200) problems.push(`${path}: answered ${status}`);
      problems.push(...(await checkScreen(page, log, path, { focus: focusAll || areas.includes(path) })));
    },
    { first },
  );
  expect(areas.length, `${role} sees some areas`).toBeGreaterThan(0);
  expect(areas.filter((href) => !visited.includes(href)), `${role}: every top bar area was checked`).toEqual([]);
  testInfo.annotations.push({ type: `${role} screens`, description: `${visited.length}: ${visited.join(' ')}` });
  await log.report();
  return { problems, visited };
}

// Each role sees different controls on the same screens (§4), so each role is walked.
// The admin's walk must also reach the main screens listed below, which proves the
// walk itself did not quietly stop early.
test.describe('every admin screen, as each kind of staff account (§4)', () => {
  test('an admin', async ({ page }, testInfo) => {
    test.setTimeout(5 * 60_000);
    await signIn(page, 'admin');
    // The walk starts at the Dashboard (/admin), whose links reach entries and photos,
    // and from them a consent record, before the consent list. When an earlier spec has
    // withdrawn that consent (core-loop does), its page has no "Record a withdrawal".
    // The active consents are opened first, so the record the walk opens can be
    // withdrawn and the withdrawal screen is checked.
    // An application's full page: the board's list opens applications in its side panel
    // (?app=, which the walk drops), and the Dashboard's University board card that linked
    // to them is gone (R34), so the walk is given one.
    const [app] = await query('select id from applications order by id limit 1');
    const { problems, visited } = await walkAs(page, 'admin', testInfo, { first: ['/admin/projects/stories', ...(app ? [`/admin/board/applications/${app.id}`] : [])] });
    // The walk reaches the screens §16 calls the main ones, not just the top bar.
    for (const kind of ['/admin/inquiries/contacts/:id', '/admin/inquiries/messages/:id', '/admin/projects/:id', '/admin/projects/review', '/admin/projects/tags', '/admin/consent/:id/withdraw', '/admin/board/applications/:id', '/admin/board/problems', '/admin/team/help', '/admin/settings', '/admin/settings/notifications', '/admin/settings/display', '/admin/settings/organization', '/admin/settings/account/password', '/admin/settings/account/recovery-codes']) {
      const re = new RegExp(`^${kind.replace(/:id/g, '[^/]+')}$`);
      expect(visited.some((p) => re.test(p)), `the walk reached ${kind}`).toBe(true);
    }
    expect(problems).toEqual([]);
  });

  test('an editor', async ({ page }, testInfo) => {
    test.setTimeout(4 * 60_000);
    await signIn(page, 'editor');
    const { problems } = await walkAs(page, 'editor', testInfo, { focusAll: false });
    expect(problems).toEqual([]);
  });

  test('a viewer', async ({ page }, testInfo) => {
    test.setTimeout(4 * 60_000);
    addAccount('a11yviewer', { roles: ['viewer'], displayName: 'Test Viewer' });
    await signIn(page, 'a11yviewer');
    const { problems } = await walkAs(page, 'viewer', testInfo, { focusAll: false });
    expect(problems).toEqual([]);
  });
});

test.describe('admin states a walk by links does not reach', () => {
  test('the Website editor: a text part, a picture part and its framing, a list, Preview, documents, Projects on the website and a picture’s framing there, and a project page with + Add team member open', async ({ page }, testInfo) => {
    test.setTimeout(6 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    await signIn(page, 'admin');

    await page.goto('/admin/website?page=home');
    const frame = page.frameLocator('iframe[data-editor-frame]');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    const panel = page.locator('[data-editor-panel]');
    await frame.locator('[data-cms-key="home.hero.title_word_1"]').first().click();
    await expect(panel.locator('[data-field="home.hero.title_word_1"]').getByLabel('Text', { exact: true })).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, a text part')));
    await frame.locator('#hero [data-cms-key][data-cms-type="image"], #hero img[data-cms-key]').first().click();
    await expect(panel.getByLabel('This picture is decorative').first()).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, a picture part')));

    await page.locator('[data-editor-preview]').click();
    const preview = page.locator('[data-preview-dialog]');
    await expect(preview).toBeVisible();
    await preview.locator('[data-preview-width="phone"]').click();
    await expect(preview.locator('[data-preview-width="phone"]')).toHaveAttribute('aria-pressed', 'true');
    problems.push(...(await checkScreen(page, log, 'Website, Preview at phone width', { focus: false })));
    await preview.locator('[data-preview-close]').click();
    await expect(preview).toBeHidden();

    // A picture's framing, open in the panel (Julian 2026-12-02; framing.js): the
    // picture to click or move with the arrow keys, Centre, the sliders, the previews.
    await page.goto('/admin/website?page=about');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await frame.locator('[data-cms-key="about.history.photo"]').click();
    await expect(panel.locator('fieldset.editor-framing .editor-framing__pad')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, a picture part with its framing')));

    // A list: no drag needed, Move up and Move down do it (2.5.7).
    await page.goto('/admin/website?page=donate');
    await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
    await panel.locator('[data-editor-everything]').click();
    await panel.getByRole('button', { name: /^Ways to give/ }).click();
    await expect(panel.locator('[data-item-up]').first()).toBeAttached();
    await expect(panel.locator('[data-item-down]').first()).toBeAttached();
    problems.push(...(await checkScreen(page, log, 'Website, a list open')));

    await page.goto('/admin/website?page=accountability');
    await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
    await panel.locator('[data-editor-everything]').click();
    await panel.getByRole('button', { name: 'Reports and documents', exact: true }).click();
    // R-DOCS: the panel is a summary now; the form is Reports & documents' own screen.
    await expect(panel.locator('[data-doc-summary]')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, Accountability documents')));
    await page.goto('/admin/website/documents/new');
    await expect(page.locator('[data-doc-form]')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, Reports & documents form')));

    // Projects on the website with as many projects as production lists (6 examples and
    // 8 programmes), whatever ran before: from about 10 rows the view is taller than the
    // page list beside it, and the sticky list's last links were focused below the
    // window (2.4.11). A fresh database has 6, so alone this spec passed and only full
    // runs failed (release verification, 2026-12-02).
    await page.goto('/admin/website?page=projects');
    await expect(page.locator('[data-projects-form]')).toBeVisible();
    const listed = await page.locator('[data-project-row]').count();
    if (listed < 14) {
      const [{ today }] = await query('select srca_today()::text as today');
      for (let i = listed; i < 14; i += 1) {
        await createProject(page, { name: `Zz a11y filler ${i + 1}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Example area (test data)', startDate: today, published: false });
      }
      await page.goto('/admin/website?page=projects');
      await expect(page.locator('[data-projects-form]')).toBeVisible();
    }
    await expect(page.locator('[data-project-row]')).toHaveCount(Math.max(listed, 14));
    // Whatever the data: the sticky page list fits in the window, so it scrolls itself
    // to a focused link instead of leaving it below the fold.
    const list = await page.locator('[data-web-pages]').evaluate((el) => ({ height: el.getBoundingClientRect().height, window: innerHeight }));
    expect(list.height, `the page list (${Math.round(list.height)} px) fits in the ${list.window} px window`).toBeLessThanOrEqual(list.window - 12);
    problems.push(...(await checkScreen(page, log, 'Website, Projects on the website')));
    await page.locator('button.web-projects__frame').first().click();
    await expect(page.locator('dialog.web-frame-dialog')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website, Projects on the website, a picture’s framing')));
    await page.locator('dialog.web-frame-dialog').getByRole('button', { name: 'Cancel' }).click();

    // Map & featured projects went (brief 2.13): a project's page has the satellite
    // picker and the "+ Add team member" list instead.
    await page.goto(`/admin/projects/${testUser('field').projectIds[0]}`);
    await page.locator('[data-team-picker] > summary').click();
    await expect(page.locator('[data-team-picker]')).toHaveAttribute('open', '');
    problems.push(...(await checkScreen(page, log, 'A project page, + Add team member open')));

    await log.report();
    expect(problems).toEqual([]);
  });

  // The "two versions" screen exists for one race: staff edit an entry while the phone,
  // which only saw the earlier version, sends its fix. The test makes that race happen for
  // real, through the phone and the admin, then scans the screen that resolves it.
  test('field entries with photos, and an entry with two versions to choose from', async ({ page, browser, baseURL }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    await signIn(page, 'admin');

    // Demo entries with photos: one waiting (photo approve boxes), one approved.
    for (const status of ['waiting', 'approved']) {
      await page.goto(`/admin/projects/review?status=${status}`);
      const reviewLinks = await page.locator('main a[href^="/admin/entries/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')).filter((h) => /^\/admin\/entries\/[0-9a-f-]{36}$/.test(h)))]);
      let found = false;
      for (const href of reviewLinks) {
        await page.goto(href);
        if ((await page.locator('main img[src^="/media/"]').count()) === 0) continue;
        problems.push(...(await checkScreen(page, log, `entry with photos (${status})`)));
        found = true;
        break;
      }
      expect(found, `the demo data has a ${status} entry with photos`).toBe(true);
    }

    // Two versions: a post from the phone, sent back, changed by staff, then fixed on the
    // phone from the version it saw (§9.7). Posted by an account of this spec's own, so
    // the demo field account's projects and posts stay as the offline spec expects them.
    const fieldUser = addAccount('a11yposter', { roles: ['field'], displayName: 'Test Field Poster' });
    const projectId = testUser('field').projectIds[0];
    await addToFieldTeam(page, projectId, fieldUser);

    let reportId = null;
    const phone = await browser.newContext({ ...devices['Pixel 7'], baseURL, permissions: ['geolocation'], geolocation: { latitude: -9.43, longitude: 159.95 } });
    try {
      const fp = await phone.newPage();
      await signIn(fp, 'a11yposter', { next: '/field/' });
      await openFieldApp(fp);
      // Add entry → Entry (brief §1.4).
      await openForm(fp, projectId, 'entry');
      for (const box of await currentScreen(fp).locator('[data-testid="indicator"][data-required="1"] [data-testid="indicator-input"]').all()) await box.fill('3');
      await currentScreen(fp).getByTestId('notes').fill('The phone’s first note.');
      const sent = await postAndSend(fp, projectId);
      reportId = sent.id;

      // Send back from the card on To review (brief 2.3.6).
      await page.goto(`/admin/projects/review?project=${projectId}`);
      const card = page.locator(`#entry-${sent.id}`);
      await card.locator('[data-sendback-toggle]').click();
      await card.getByLabel(/Why are you sending it back/).fill('Please add the attendance.');
      await card.locator('[data-sendback-form] button[type="submit"]').click();
      await page.waitForURL((url) => url.pathname === '/admin/projects/review');
      // The phone learns it was sent back (still version 1)...
      await fp.getByTestId('sync-now').click();
      const item = fp.locator(`#screen-project [data-testid="entry-card"][data-entry-id="${sent.id}"]`);
      await expect(item).toHaveAttribute('data-status', 'sentBack', { timeout: 30_000 });
      // ...then staff change the entry (version 2) before the phone's fix arrives.
      await page.goto(`/admin/entries/${sent.id}/edit`);
      await page.locator('#edit-note').fill('The note as staff corrected it.');
      await page.getByRole('button', { name: 'Save as a new version' }).click();
      await page.waitForURL((url) => url.pathname === `/admin/entries/${sent.id}`);
      // Fix: the Entry form filled in, the reason on top (brief §1.4).
      await item.getByTestId('fix').click();
      await expect(currentScreen(fp).getByTestId('form-why')).toContainText('Please add the attendance.');
      await currentScreen(fp).getByTestId('notes').fill('The phone’s fixed note.');
      await currentScreen(fp).getByTestId('send').click();
      await expect.poll(() => outboxCounts(fp), { timeout: 60_000, message: 'the phone sends its fix' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    } finally {
      await phone.close();
    }
    await expect
      .poll(async () => {
        await page.goto(`/admin/entries/${reportId}`);
        return page.getByRole('heading', { name: 'Two versions of this entry' }).count();
      }, { timeout: 30_000, message: 'the phone’s fix arrives as a second version' })
      .toBe(1);
    problems.push(...(await checkScreen(page, log, 'entry with two versions to choose from')));

    await log.report();
    expect(problems).toEqual([]);
  });

  test('the blocked-delete message and the forms the server sends back with errors', async ({ page }, testInfo) => {
    test.setTimeout(2 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    await signIn(page, 'admin');

    // Data: a row other rows still point to can't be deleted, and the page says which.
    const projectId = testUser('field').projectIds[0];
    await page.goto(`/admin/data/projects/${projectId}/delete`);
    await expect(page.locator('#delete-blocked-title')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Data, blocked delete')));

    // Forms the server sends back (422) with a message under each field. The browser's
    // own checks are switched off first (novalidate), as for someone whose browser has
    // none, so the server answers.
    // Team's Invite someone card (a role is chosen; the email is left wrong).
    const forms = [
      ['/admin/inquiries/contacts/new', '/admin/inquiries/contacts'],
      ['/admin/projects/new', '/admin/projects'],
      ['/admin/projects/consents/new', '/admin/projects/consents'],
      ['/admin/team', '/admin/team/invite', (form) => form.locator('input[name="role"][value="field"]').check()],
      ['/admin/board/problems/new', '/admin/board/problems'],
      [`/admin/projects/${projectId}`, `/admin/projects/${projectId}`],
      ['/admin/data/project_tags/new', '/admin/data/project_tags'],
    ];
    for (const [path, action, prepare] of forms) {
      await page.goto(path);
      const form = page.locator(`main form[action="${action}"]`).first();
      await expect(form, `${path} has its form`).toHaveCount(1);
      await prepare?.(form);
      await form.evaluate((f) => {
        f.noValidate = true;
        for (const el of f.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')) el.value = el.type === 'email' ? 'not an address' : '';
      });
      const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === action);
      // The project page's Save sits in a bar outside its form (form="project-form").
      const formId = await form.getAttribute('id');
      const submit = formId ? page.locator(`button[type="submit"][form="${formId}"]`).or(form.locator('button[type="submit"]')) : form.locator('button[type="submit"]');
      await submit.first().click();
      expect((await answered).status(), `${path} is sent back`).toBe(422);
      await page.waitForLoadState();
      await expect(page.locator('main [aria-invalid="true"]').first(), `${path} marks a field`).toBeVisible();
      problems.push(...(await checkScreen(page, log, `${path} sent back with errors`)));
    }

    await log.report();
    expect(problems).toEqual([]);
  });

  test('the page a field account gets at /admin (403)', async ({ page }, testInfo) => {
    const log = scanLog(testInfo);
    await signIn(page, 'field');
    const res = await page.goto('/admin');
    expect(res.status()).toBe(403);
    const problems = await checkScreen(page, log, '/admin as a field account');
    await log.report();
    expect(problems).toEqual([]);
  });
});

test.describe('the sign-in pages', () => {
  test('/login with an error, /mfa and /mfa/recovery', async ({ page }, testInfo) => {
    const log = scanLog(testInfo);
    const problems = [];
    // An account of this test's own: the wrong password and code below count toward
    // its lockout (§15), which must not touch the accounts other specs sign in with.
    const user = addAccount('a11ysignin', { roles: ['editor'], displayName: 'Test Sign In' });

    await page.goto('/login');
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill('not the password');
    await page.locator('form[action="/login"] button[type="submit"]').click();
    await expect(page.locator('#form-error')).toBeVisible();
    problems.push(...(await checkScreen(page, log, '/login with an error')));
    // 3.3.8: the browser and password managers may fill these in (§15).
    await expect(page.locator('#login-email')).toHaveAttribute('autocomplete', 'username');
    await expect(page.locator('#login-password')).toHaveAttribute('autocomplete', 'current-password');

    await page.locator('#login-password').fill(user.password);
    await page.locator('form[action="/login"] button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === '/mfa');
    problems.push(...(await checkScreen(page, log, '/mfa')));
    await expect(page.locator('#mfa-code')).toHaveAttribute('autocomplete', 'one-time-code');
    await page.locator('#mfa-code').fill('000000');
    await page.locator('form[action="/mfa"] button[type="submit"]').click();
    await expect(page.locator('#form-error')).toBeVisible();
    problems.push(...(await checkScreen(page, log, '/mfa with an error')));

    await page.goto('/mfa/recovery');
    await expect(page.locator('form[action="/mfa/recovery"]')).toBeVisible();
    problems.push(...(await checkScreen(page, log, '/mfa/recovery')));

    await log.report();
    expect(problems).toEqual([]);
  });

  test('signing in by pasting the address, the password and the code (3.3.8)', async ({ page, context }) => {
    // Accessible authentication: nothing stops a paste, so a password manager or a
    // code copied from an authenticator app works without retyping anything.
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const user = addAccount('a11ypaste', { roles: ['editor'], displayName: 'Test Paste' });
    const paste = async (selector, text) => {
      await page.evaluate((t) => navigator.clipboard.writeText(t), text);
      await page.locator(selector).focus();
      await page.keyboard.press('ControlOrMeta+V');
      await expect(page.locator(selector)).toHaveValue(text);
    };
    await page.goto('/login');
    await paste('#login-email', user.email);
    await paste('#login-password', user.password);
    await page.locator('form[action="/login"] button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === '/mfa');
    await paste('#mfa-code', await freshCode(user));
    await page.locator('form[action="/mfa"] button[type="submit"]').click();
    // A Website editor's admin opens on the Website (R23; /admin is the Dashboard for
    // admins and View only).
    await page.waitForURL((url) => url.pathname === '/admin/website');
  });

  // The invite page sets autocomplete tokens (username, new-password) so a password
  // manager can fill and save the password (WCAG 1.3.5, 3.3.8). A mismatched confirmation
  // is typed once on purpose to scan the page with its error.
  test('/invite, an invite link, MFA set-up and the recovery codes', async ({ page, baseURL }, testInfo) => {
    const log = scanLog(testInfo);
    const problems = [];

    await page.goto('/invite');
    problems.push(...(await checkScreen(page, log, '/invite')));

    const email = `a11y-owner-${Date.now()}@example.org`;
    const out = execFileSync(process.execPath, ['scripts/create-admin.mjs', '--email', email], {
      env: { ...process.env, DB_NAME: process.env.E2E_DB_NAME, PUBLIC_BASE_URL: baseURL },
    }).toString();
    const link = /(http\S+\/invite\/\S+)/.exec(out)?.[1];
    expect(link, 'create-admin prints an invite link').toBeTruthy();

    await page.goto(link);
    problems.push(...(await checkScreen(page, log, '/invite/:token')));
    await expect(page.locator('#invite-email')).toHaveAttribute('autocomplete', 'username');
    await expect(page.locator('#invite-password')).toHaveAttribute('autocomplete', 'new-password');
    await expect(page.locator('#invite-confirm')).toHaveAttribute('autocomplete', 'new-password');
    await page.locator('input[name="displayName"]').fill('Test Owner');
    await page.locator('input[name="password"]').fill('a different quiet lagoon at first light');
    await page.locator('input[name="passwordConfirm"]').fill('a different quiet lagoon');
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator('#form-error, [aria-invalid="true"]').first()).toBeVisible();
    problems.push(...(await checkScreen(page, log, '/invite/:token with an error')));
    await page.locator('input[name="password"]').fill('a different quiet lagoon at first light');
    await page.locator('input[name="passwordConfirm"]').fill('a different quiet lagoon at first light');
    await page.locator('form button[type="submit"]').click();

    await expect(page.locator('img.auth__qr')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'MFA set-up')));
    const secret = (await page.locator('#mfa-secret').textContent()).replace(/\s+/g, '');
    await page.locator('#mfa-code').fill(generateSync({ secret }));
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator('#recovery-codes li')).toHaveCount(10);
    problems.push(...(await checkScreen(page, log, 'recovery codes')));

    await log.report();
    expect(problems).toEqual([]);
  });
});
