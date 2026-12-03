// The keyboard-only walkthrough (§16 "A keyboard-only walkthrough checklist"; the
// checklist is in docs/ACCESSIBILITY.md), scripted where Playwright can drive it:
//
//   1. On every public page (found by following the site's links), at desktop size and
//      in a phone-sized window: the first Tab shows "Skip to main content" and Enter
//      moves focus to the main area (item 1); Tab reaches every visible link, button
//      and form control (item 2); every stop shows a focus ring that differs from its
//      unfocused look (2.4.7) and is never covered by the sticky top bar, going down
//      with Tab or back up with Shift+Tab (2.4.11, item 3).
//   2. Donate's "Change" for the kind of inquiry opens and closes with Enter and Space
//      (item 7; "How we count this" left the public figures, DECISIONS §49); the inquiry form's error summary takes
//      focus and its links move focus to the field (item 6). The form is not sent
//      here: the run shares the per-network form limit (20 accepted an hour since
//      final polish call 26) with the specs that do send one.
//   3. The four §21.4 admin tasks with the keyboard alone: set up the check-in line (the project page),
//      approve a field entry, publish an update, and the contacts list's Select more
//      (the inquiries spreadsheet download by keyboard is in
//      data-spending.desktop.spec.js); and posting from the field app with the
//      keyboard (the entry the admin then approves).
// Items 4 and 5 (the About and Get involved menus and the phone Menu panel by
// keyboard, Escape returning focus) are nav.spec.js and foundation.spec.js. What a
// script can't judge (that the order makes sense, that a screen reader reads the
// errors) was done by hand and is recorded in docs/ACCESSIBILITY.md.
//
// Each step reaches its control with Tab (tabTo below): if a control can only be
// reached with the mouse, the step fails saying so.
//
// Set-up: the desktop project, the run's shared server and database. Part 1 needs no
// account; part 3 signs in as the admin, makes its own unpublished example project and
// its own field account (addAccount 'kbfield') so its entry cannot be confused with
// another spec's, and drives a Pixel 7 context for the field app.

import { test, expect, devices } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, createProject } from './helpers/admin.js';
import { tabThrough } from './helpers/axe.js';
import { signIn } from './helpers/auth.js';
import { closeDb } from './helpers/db.js';
import { selectMoreDone, selectMoreKeyboard } from './helpers/select-more.js';
import { openFieldApp, outboxCounts } from './helpers/field.js';
import { discoverPages } from './helpers/site-pages.js';

test.afterAll(closeDb);

/**
 * Press Tab (or Shift+Tab) until `locator` has focus, as someone without a mouse
 * would; fails if it is never reached.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} locator
 * @param {{max?: number, back?: boolean}} [opts]
 * @returns {Promise<number>} how many presses it took
 */
async function tabTo(page, locator, { max = 150, back = false } = {}) {
  await expect(locator).toHaveCount(1);
  const el = await locator.elementHandle();
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    if (await el.evaluate((node) => node === document.activeElement)) return i;
  }
  throw new Error(`${locator} was not reached with ${back ? 'Shift+Tab' : 'Tab'} in ${max} presses`);
}

// ---------------------------------------------------------------------------------
// 1. Every public page

// The list of public pages is found once (by following links, helpers/site-pages.js) and
// shared by the desktop and phone walks. Pages that differ only by a query value (each
// project's "Help with this project" form) are walked once.
let found = null;
async function publicPages(request) {
  if (found) return found;
  const { pages } = await discoverPages({
    // Nothing links to the Our work pages or Donate any more, so the walk starts there
    // too (as a11y-public.spec.js does).
    start: ['/', '/login', '/invite', '/our-work/education', '/our-work/basic-needs', '/our-work/job-creation', '/get-involved/donate'],
    get: async (path) => {
      const res = await request.get(path);
      const html = (res.headers()['content-type'] ?? '').includes('text/html') && res.ok() ? await res.text() : null;
      return { status: res.status(), html };
    },
  });
  // One "Help with this project" form is enough: the others are the same page.
  const seenQuery = new Set();
  found = pages
    .filter((p) => p.status === 200)
    .map((p) => p.path)
    .filter((path) => {
      const m = /^(\/[^?]*)\?(\w+)=/.exec(path);
      if (!m) return true;
      const key = `${m[1]}?${m[2]}`;
      if (seenQuery.has(key)) return false;
      seenQuery.add(key);
      return true;
    });
  return found;
}

// The walk itself. Problems are collected per page and returned together, so one run
// lists every page that fails instead of stopping at the first. tabThrough (helpers/
// axe.js) presses Tab until focus comes back round, checking each stop's focus ring and
// whether the sticky bar covers it.
async function walkEveryPage(page, request) {
  test.setTimeout(10 * 60_000);
  const paths = await publicPages(request);
  expect(paths.length).toBeGreaterThan(20);
  test.info().annotations.push({ type: 'pages walked', description: `${paths.length}: ${paths.join(' ')}` });
  const problems = [];
  for (const path of paths) {
    await test.step(path, async () => {
      await page.goto(path);
      await page.waitForLoadState('networkidle').catch(() => {});

      // Item 1: the skip link first, visible, and Enter lands in main.
      await page.keyboard.press('Tab');
      const skip = page.locator('a.skip-link').first();
      if (!(await skip.evaluate((el) => el === document.activeElement).catch(() => false))) problems.push(`${path}: the first Tab is not "Skip to main content"`);
      else {
        const top = await skip.evaluate((el) => el.getBoundingClientRect().top);
        if (top < 0) problems.push(`${path}: the skip link is focused but off screen`);
        await page.keyboard.press('Enter');
        const inMain = await page.evaluate(() => Boolean(document.activeElement?.closest('main')));
        if (!inMain) problems.push(`${path}: Enter on the skip link does not move focus to the main area`);
      }

      // Items 2 and 3, forward and back.
      const down = await tabThrough(page, { max: 250 });
      for (const n of down.noIndicator) problems.push(`${path}: no visible focus indicator on ${n}`);
      for (const n of down.hidden) problems.push(`${path}: focused element hidden (Tab): ${n}`);
      for (const n of down.unreached) problems.push(`${path}: never reached with Tab: ${n}`);
      if (down.stops.length >= 250) problems.push(`${path}: Tab did not come back round within 250 stops`);
      const up = await tabThrough(page, { max: 250, key: 'Shift+Tab' });
      for (const n of up.hidden) problems.push(`${path}: focused element hidden (Shift+Tab): ${n}`);
    });
  }
  return problems;
}

test.describe('every public page with the keyboard alone, at desktop size', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('skip link, every control reached, focus always visible and never under the top bar', async ({ page, request }) => {
    expect(await walkEveryPage(page, request)).toEqual([]);
  });
});

test.describe('every public page with the keyboard alone, in a phone-sized window', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('skip link, every control reached, focus always visible and never under the top bar', async ({ page, request }) => {
    expect(await walkEveryPage(page, request)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------
// 2. Disclosures and the form's errors

test.describe('public controls with the keyboard', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Donate\'s "Change" for the kind of inquiry opens with Enter and Space (item 7)', async ({ page }) => {
    // The public pages' one disclosure: the inquiry form's "I'm getting in touch as:
    // Individual donor · Change" on Donate. A figure's "How we count this" left the
    // public pages at the user's request (DECISIONS §49).
    for (const [path, selector] of [
      ['/get-involved/donate', 'main details.inquiry-type summary'],
    ]) {
      await page.goto(path);
      const summary = page.locator(selector).first();
      const details = summary.locator('xpath=..');
      await tabTo(page, summary);
      await expect(details).not.toHaveAttribute('open', '');
      await page.keyboard.press('Enter');
      await expect(details, `${path}: Enter opens it`).toHaveAttribute('open', '');
      await page.keyboard.press('Space');
      await expect(details, `${path}: Space closes it`).not.toHaveAttribute('open', '');
    }
  });

  // Sending the empty form shows the error summary with focus on it (so a screen reader
  // reads it at once); each link in it moves focus to its field, which is marked invalid
  // and tied to its message with aria-describedby (WCAG 3.3.1, 1.3.1).
  test('the inquiry form: its error summary takes focus and each error leads to its field (item 6)', async ({ page }) => {
    await page.goto('/contact');
    await expect(page.locator('html.js')).toHaveCount(1);
    await tabTo(page, page.locator('#inquiry-form button[type="submit"]'));
    await page.keyboard.press('Enter');
    const summary = page.locator('#inquiry-errors');
    await expect(summary).toBeFocused();
    const links = summary.locator('[data-error-link]');
    expect(await links.count()).toBeGreaterThan(0);
    await page.keyboard.press('Tab');
    await expect(links.first()).toBeFocused();
    await page.keyboard.press('Enter');
    const field = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName, described: el?.getAttribute('aria-describedby') ?? '', invalid: el?.getAttribute('aria-invalid') };
    });
    expect(['INPUT', 'TEXTAREA', 'SELECT']).toContain(field.tag);
    expect(field.invalid, 'the field is marked invalid').toBe('true');
    expect(field.described, 'and its message is tied to it').not.toBe('');
  });
});

// ---------------------------------------------------------------------------------
// 3. The §21.4 tasks, and posting from the field app

test.describe('the four §21.4 admin tasks and a field post, with the keyboard alone', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // One story in steps, each reaching its controls with Tab only. The test name keeps its
  // original wording; the last step is now the contacts list's Select more (see the
  // header).
  test('set up the check-in line, post from the phone, approve it, publish an update, export the CRM', async ({ page, browser, baseURL }) => {
    test.setTimeout(4 * 60_000);
    await signIn(page, 'admin');
    const name = `Keyboard check ${Date.now().toString(36)}`;
    // Setup, not one of the tasks: a project of this test's own, not on the website,
    // with a field account of its own on its team.
    const { id: projectId } = await createProject(page, { name, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: '2026-11-01', published: false });
    const worker = addAccount('kbfield', { roles: ['field'], displayName: 'Test Keyboard Field' });
    await addToFieldTeam(page, projectId, worker);

    await test.step('set up the check-ins', async () => {
      // The project page's Check-ins (Julian, 2026-12-02): the first check-in's How often.
      await page.goto(`/admin/projects/${projectId}`);
      const every = page.locator('#ckEvery-1');
      await tabTo(page, every, { max: 300 });
      // Typing on a focused <select> picks the option whose text starts with what is typed
      // ("Every 2 weeks"), the keyboard way to choose without opening the list.
      await page.keyboard.type('every 2');
      await expect(every).toHaveValue('two_weeks');
      await tabTo(page, page.locator('.proj-savebar button[type="submit"]'), { max: 300 });
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === `/admin/projects/${projectId}`);
      await expect(page.locator('#ckEvery-1')).toHaveValue('two_weeks');
    });

    let reportId = null;
    await test.step('post from the field app', async () => {
      const phone = await browser.newContext({ ...devices['Pixel 7'], baseURL });
      try {
        const fp = await phone.newPage();
        await signIn(fp, 'kbfield', { next: '/field/' });
        await openFieldApp(fp, { projects: 1 });
        await tabTo(fp, fp.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`));
        await fp.keyboard.press('Enter');
        await expect(fp.getByTestId('screen-project')).toBeVisible();
        // Add entry opens the sheet; Entry opens the form (brief §1.4).
        await tabTo(fp, fp.getByTestId('add-entry'));
        await fp.keyboard.press('Enter');
        await expect(fp.getByTestId('add-sheet')).toBeVisible();
        await tabTo(fp, fp.getByTestId('choose-entry'));
        await fp.keyboard.press('Enter');
        const screen = fp.getByTestId('screen-entry');
        await expect(screen.getByTestId('send')).toBeVisible();
        // The required numbers, typed (the − and + buttons are keyboard buttons too).
        for (const box of await screen.locator('[data-testid="indicator"][data-required="1"] [data-testid="indicator-input"]').all()) {
          await tabTo(fp, box);
          await fp.keyboard.type('3');
        }
        await tabTo(fp, screen.getByTestId('notes'));
        await fp.keyboard.type('Posted with the keyboard alone.');
        await tabTo(fp, screen.getByTestId('send'));
        await fp.keyboard.press('Enter');
        await expect.poll(() => outboxCounts(fp), { timeout: 60_000, message: 'the post is sent' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
        await expect(fp.getByTestId('screen-project')).toBeVisible();
        const item = fp.locator('#screen-project [data-testid="entry-card"]').first();
        await expect(item).toHaveAttribute('data-status', 'waiting');
        reportId = await item.getAttribute('data-entry-id');
      } finally {
        await phone.close();
      }
    });

    await test.step('approve a field entry', async () => {
      // Projects → To review: the entry's card, its Approve button (brief 2.3.6).
      await page.goto('/admin/projects/review');
      await tabTo(page, page.locator(`#entry-${reportId} [data-approve]`), { max: 300 });
      // The page is already at /admin/projects/review, so wait for the POST and the
      // reloaded list (the card leaves Waiting), not for the address.
      const approved = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/admin/projects/review/${reportId}/approve`);
      await page.keyboard.press('Enter');
      expect((await approved).status()).toBe(303);
      await expect(page.locator(`#entry-${reportId}`)).toHaveCount(0);
      await page.goto(`/admin/entries/${reportId}`);
      await expect(page.locator('main .badge').first()).toHaveText('Approved');
    });

    await test.step('publish an update (Website: Everything on this page, the keyboard way into a part)', async () => {
      const key = 'accessibility.draft_notice';
      const publish = async (text) => {
        await page.goto('/admin/website?page=accessibility');
        await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
        await tabTo(page, page.locator('[data-editor-panel] [data-editor-everything]'), { max: 300 });
        await page.keyboard.press('Enter');
        const part = page.locator('[data-editor-panel]').getByRole('button', { name: 'Top of page', exact: true });
        await tabTo(page, part, { max: 40 });
        await page.keyboard.press('Enter');
        const input = page.locator(`[data-field="${key}"] textarea, [data-field="${key}"] input[type="text"]`).first();
        await tabTo(page, input, { max: 40 });
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(text);
        await expect(page.locator(`[data-field="${key}"] .editor-status`)).toHaveText(/Saved as a draft/);
        await tabTo(page, page.locator('[data-editor-publish]'), { back: true, max: 300 });
        await page.keyboard.press('Enter');
        const dialog = page.locator('[data-publish-dialog]');
        await expect(dialog).toBeVisible();
        const confirm = dialog.locator('[data-publish-confirm]');
        await expect(confirm).toBeEnabled();
        await tabTo(page, confirm, { max: 20 });
        await page.keyboard.press('Enter');
        await expect(dialog).toBeHidden();
        await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
      };
      // The words are put back afterwards, so the public Accessibility page is as seeded for
      // the specs that run later.
      const before = 'Draft for SRCA review';
      await publish('Draft for SRCA review (keyboard check)');
      const visitor = await browser.newContext({ baseURL });
      try {
        const vp = await visitor.newPage();
        await vp.goto('/accessibility');
        await expect(vp.locator(`[data-cms-key="${key}"]`)).toHaveText('Draft for SRCA review (keyboard check)');
      } finally {
        await visitor.close();
      }
      await publish(before);
    });

    await test.step('Inquiries → Contacts: Select more, tick two contacts with the keyboard, then Done (R7: Merge is gone)', async () => {
      await selectMoreKeyboard(page, { path: '/admin/inquiries/contacts', ticks: 2 });
      await selectMoreDone(page);
    });
  });
});
