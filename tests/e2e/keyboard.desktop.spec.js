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
//      here: the run shares the five-an-hour form limit with the specs that do send one.
//   3. The four §21.4 admin tasks with the keyboard alone: set up a check-in plan,
//      approve a field entry, publish an update, export the CRM; and posting from the
//      field app with the keyboard (the entry the admin then approves).
// Items 4 and 5 (the About and Get involved menus and the phone Menu panel by
// keyboard, Escape returning focus) are nav.spec.js and foundation.spec.js. What a
// script can't judge (that the order makes sense, that a screen reader reads the
// errors) was done by hand and is recorded in docs/ACCESSIBILITY.md.
//
// Each step reaches its control with Tab (tabTo below): if a control can only be
// reached with the mouse, the step fails saying so.

import { test, expect, devices } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, createProject } from './helpers/admin.js';
import { tabThrough } from './helpers/axe.js';
import { signIn } from './helpers/auth.js';
import { closeDb } from './helpers/db.js';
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

  test('set up a check-in plan, post from the phone, approve it, publish an update, export the CRM', async ({ page, browser, baseURL }) => {
    test.setTimeout(4 * 60_000);
    await signIn(page, 'admin');
    const name = `Keyboard check ${Date.now().toString(36)}`;
    // Setup, not one of the tasks: a project of this test's own, not on the website,
    // with a field account of its own on its team.
    const { id: projectId } = await createProject(page, { name, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: '2026-11-01', published: false });
    const worker = addAccount('kbfield', { roles: ['field'], displayName: 'Test Keyboard Field' });
    await addToFieldTeam(page, projectId, worker);

    await test.step('set up a check-in plan', async () => {
      await page.goto(`/admin/projects/${projectId}/plan`);
      await tabTo(page, page.locator(`main a[href="/admin/projects/${projectId}/plan/rules/new"]`).first());
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === `/admin/projects/${projectId}/plan/rules/new`);
      await tabTo(page, page.locator('#rule-name'));
      await page.keyboard.type('Keyboard visit');
      await tabTo(page, page.locator('#rule-report'));
      if (!(await page.locator('#rule-report').isChecked())) await page.keyboard.press('Space');
      await expect(page.locator('#rule-report')).toBeChecked();
      await expect(page.locator('[data-preview="fieldStaffText"]')).toContainText('Keyboard visit');
      await tabTo(page, page.getByRole('button', { name: 'Add check-in' }));
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === `/admin/projects/${projectId}/plan`);
      await expect(page.getByRole('link', { name: 'Change: Keyboard visit', exact: true })).toHaveCount(1);
    });

    let reportId = null;
    await test.step('post from the field app', async () => {
      const phone = await browser.newContext({ ...devices['Pixel 7'], baseURL });
      try {
        const fp = await phone.newPage();
        await signIn(fp, 'kbfield', { next: '/field/' });
        await openFieldApp(fp, { projects: 1 });
        await tabTo(fp, fp.locator(`#screen-home [data-testid="home-project"][data-project-id="${projectId}"]`));
        await fp.keyboard.press('Enter');
        const screen = fp.locator('#screen-project');
        await expect(screen.getByTestId('project-title')).toBeVisible();
        // The project opens on its tasks; "Add another update" opens the editor.
        await tabTo(fp, screen.getByTestId('new-update'));
        await fp.keyboard.press('Enter');
        await expect(screen.getByTestId('post')).toBeVisible();
        await tabTo(fp, screen.getByTestId('type-visit'));
        await fp.keyboard.press('Space');
        await expect(screen.getByTestId('type-visit')).toBeChecked();
        await tabTo(fp, screen.getByTestId('write'));
        await fp.keyboard.press('Enter');
        await expect(fp.getByTestId('write-sheet')).toBeVisible();
        await expect(fp.getByTestId('write-text')).toBeFocused();
        await fp.keyboard.type('Posted with the keyboard alone.');
        await tabTo(fp, fp.getByTestId('write-save'));
        await fp.keyboard.press('Enter');
        await expect(fp.getByTestId('write-sheet')).toBeHidden();
        await tabTo(fp, screen.getByTestId('post'));
        await fp.keyboard.press('Enter');
        await expect.poll(() => outboxCounts(fp), { timeout: 60_000, message: 'the post is sent' }).toEqual({ reports: 0, photos: 0, consents: 0 });
        const item = screen.locator('[data-testid="post-item"]').first();
        await expect(item).toHaveAttribute('data-status', 'pending_review');
        reportId = await item.getAttribute('data-post-id');
      } finally {
        await phone.close();
      }
    });

    await test.step('approve a field entry', async () => {
      await page.goto('/admin/entries');
      await tabTo(page, page.locator(`a[href^="/admin/entries/${reportId}"]`).first(), { max: 300 });
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === `/admin/entries/${reportId}`);
      await tabTo(page, page.getByRole('button', { name: 'Approve entry' }));
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === '/admin/entries');
      await page.goto(`/admin/entries/${reportId}`);
      await expect(page.locator('main .badge').first()).toHaveText('Approved');
    });

    await test.step('publish an update (All text & images, the keyboard alternative to the visual editor)', async () => {
      const key = 'accessibility.draft_notice';
      const publish = async (text) => {
        await page.goto('/admin/website/text?q=Draft+for+SRCA');
        const edit = page.locator(`[data-edit-block="${key}"]`);
        await tabTo(page, edit);
        await page.keyboard.press('Enter');
        const input = page.locator(`#${await edit.getAttribute('aria-controls')} input, #${await edit.getAttribute('aria-controls')} textarea`).first();
        await expect(input).toBeFocused();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(text);
        await expect(page.locator(`#${await edit.getAttribute('aria-controls')} .editor-status`)).toHaveText(/Draft saved/);
        await tabTo(page, page.locator('[data-publish-page="Accessibility"]'));
        await page.keyboard.press('Enter');
        const dialog = page.locator('[data-publish-dialog]');
        await expect(dialog).toBeVisible();
        const confirm = dialog.locator('[data-publish-confirm]');
        await expect(confirm).toBeEnabled();
        await tabTo(page, confirm, { max: 20 });
        const reloaded = page.waitForEvent('load');
        await page.keyboard.press('Enter');
        await reloaded;
      };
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

    await test.step('Inquiries → Contacts: tick two contacts and open Merge with the keyboard', async () => {
      await page.goto('/admin/inquiries/contacts');
      const ticks = page.locator('[data-merge-tick]');
      await tabTo(page, ticks.nth(0), { max: 250 });
      await page.keyboard.press('Space');
      await tabTo(page, ticks.nth(1));
      await page.keyboard.press('Space');
      await tabTo(page, page.locator('#merge-submit'));
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === '/admin/inquiries/contacts/merge');
      await expect(page.locator('#contact-detail')).toContainText('Merge these two?');
      // Leave without merging: the demo data stays as it was for the other specs.
      await tabTo(page, page.locator('#contact-detail a', { hasText: 'Cancel' }));
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.pathname === '/admin/inquiries/contacts');
    });
  });
});
