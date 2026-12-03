// Regression tests for the overnight sweep of the Website editor's browser code
// (public/js/admin/editor.js and its helpers, split-panel.js). Each test pins down one
// bug that was found and fixed:
//   - a failed autosave is held and asked about, not forgotten (DECISIONS §23);
//   - opening or closing a list item saves what was typed first;
//   - choosing the picture already in place keeps its framing (§62);
//   - the picture upload refuses a PDF before sending it to the library;
//   - an expired session in Activity history goes to sign-in, not into the panel;
//   - a click on a Projects drag handle without a move changes nothing;
//   - a cancelled list drag is not saved as a new order;
//   - "Show more pictures" never draws a picture twice;
//   - Publish after a failed count does not claim the page is up to date;
//   - "Show me"-style scrolls in the framed page honour reduced motion.
// Every test that makes drafts on About removes them again and checks the page is
// "Up to date", because website-editor.spec.js and website-framing.desktop.spec.js
// (later in the same run) start from that.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

async function editorFrame(page) {
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
  return frame;
}

// The block as the API has it now (GET …/blocks/:key, with the page's own session).
async function blockNow(page, key) {
  const res = await page.request.get(`/api/admin/content/blocks/${encodeURIComponent(key)}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()).block;
}

// Throw away a block's draft through the API (as "Undo my changes" does), so later
// specs find About as published.
async function discardDraft(page, key) {
  const block = await blockNow(page, key);
  if (!block.hasDraft) return;
  const out = await page.evaluate(
    async ({ key, updatedAt }) => {
      const res = await fetch(`/api/admin/content/blocks/${encodeURIComponent(key)}/discard`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]').content },
        body: JSON.stringify({ expectedUpdatedAt: new Date(updatedAt).toISOString() }),
      });
      return res.status;
    },
    { key, updatedAt: block.updatedAt },
  );
  expect(out).toBe(200);
}

const isBlockPut = (req) => req.method() === 'PUT' && req.url().includes('/api/admin/content/blocks/');

test('a failed autosave is held: opening another part asks first, and the next flush sends it', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const KEY = 'about.mission.heading';
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
    const offline = (route) => (route.request().method() === 'PUT' ? route.abort() : route.fallback());
    await page.route('**/api/admin/content/blocks/**', offline);

    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Section heading');
    const box = panel.locator(`[data-field="${KEY}"]`).getByLabel('Text', { exact: true });
    await box.fill('Typed while offline');
    const status = panel.locator(`[data-field="${KEY}"] .editor-status`);
    await expect(status).toHaveAttribute('data-tone', 'error');

    // Another part: the save is tried again, fails again, and the person is asked.
    const confirm = page.locator('#admin-confirm');
    await frame.locator('[data-cms-key="about.mission.body"]').click();
    await expect(confirm).toBeVisible();
    await expect(confirm.locator('#admin-confirm-title')).toHaveText('Your last change was not saved');
    await confirm.locator('[data-confirm-cancel]').click();
    await expect(confirm).toBeHidden();
    // Cancelled: the panel and the words stay.
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Section heading');
    await expect(box).toHaveValue('Typed while offline');

    // Leaving the page while it is held: the browser's own "Leave site?" question.
    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();

    // Back online: the next flush sends the held words, so the part opens without asking.
    await page.unroute('**/api/admin/content/blocks/**', offline);
    await frame.locator('[data-cms-key="about.mission.body"]').click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Our mission');
    await expect(confirm).toBeHidden();
    expect((await blockNow(page, KEY)).current.textValue).toBe('Typed while offline');

    await discardDraft(page, KEY);
  } finally {
    await admin.close();
  }
});

test('a failed autosave can be let go: "Leave it" drops it, and leaving then does not ask', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const KEY = 'about.mission.heading';
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await page.route('**/api/admin/content/blocks/**', (route) => (route.request().method() === 'PUT' ? route.abort() : route.fallback()));
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const panel = page.locator('[data-editor-panel]');
    await panel.locator(`[data-field="${KEY}"]`).getByLabel('Text', { exact: true }).fill('Not wanted');
    await expect(panel.locator(`[data-field="${KEY}"] .editor-status`)).toHaveAttribute('data-tone', 'error');
    await frame.locator('[data-cms-key="about.mission.body"]').click();
    const confirm = page.locator('#admin-confirm');
    await expect(confirm).toBeVisible();
    await confirm.locator('[data-confirm-ok]').click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Our mission');
    // Nothing is held any more: the page unloads without a question.
    let asked = false;
    page.on('dialog', (d) => {
      asked = true;
      d.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => page.isClosed()).toBe(true);
    expect(asked).toBe(false);
  } finally {
    await admin.close();
  }
});

// About → Current partners, with two new draft items A and B open. Returns their ids
// and a cleanup that removes them again.
async function twoPartners(page) {
  const panel = page.locator('[data-editor-panel]');
  await panel.locator('[data-editor-everything]').click();
  await panel.getByRole('button', { name: /^Current partners \(/ }).click();
  const ids = [];
  const items = panel.locator('.list-editor__item');
  await expect(panel.getByRole('button', { name: 'Add an item' })).toBeVisible();
  for (const name of ['Alpha One', 'Bravo One']) {
    const count = await items.count();
    await panel.getByRole('button', { name: 'Add an item' }).click();
    await expect(items).toHaveCount(count + 1);
    const item = items.last();
    await expect(item.locator('[data-item-field="name"]')).toBeVisible();
    ids.push(await item.getAttribute('data-item-id'));
    await item.locator('[data-item-field="name"]').getByLabel('Text', { exact: true }).fill(name);
    await expect(item.locator('[data-item-field="name"] .editor-status')).toHaveText('Saved as a draft');
  }
  const cleanup = async () => {
    for (const id of ids) {
      const row = panel.locator(`.list-editor__item[data-item-id="${id}"]`);
      if (!(await row.count())) continue;
      await row.locator('.list-editor__buttons .button--danger').click();
      await page.locator('#admin-confirm [data-confirm-ok]').click();
      await expect(panel.locator(`.list-editor__item[data-item-id="${id}"]`)).toHaveCount(0);
    }
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  };
  return { panel, ids, cleanup };
}

test('opening or closing a list item saves what was typed first, so the redraw shows it', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=about');
    await editorFrame(page);
    const { panel, ids, cleanup } = await twoPartners(page);
    const [a, b] = ids;
    const nameA = () => panel.locator(`[data-item-id="${a}"] [data-item-field="name"]`).getByLabel('Text', { exact: true });
    await nameA().fill('Alpha Two');
    // At once, before the typing pause: close B.
    await panel.locator(`[data-item-edit="${b}"]`).click();
    await expect(panel.locator(`[data-item-edit="${b}"]`)).toHaveAttribute('aria-expanded', 'false');
    await page.waitForLoadState('networkidle');
    await expect(nameA()).toHaveValue('Alpha Two');
    // A further edit is saved, not refused as "Someone else changed this".
    await nameA().fill('Alpha Three');
    await expect(panel.locator(`[data-item-id="${a}"] [data-item-field="name"] .editor-status`)).toHaveText('Saved as a draft');
    await cleanup();
  } finally {
    await admin.close();
  }
});

test('a cancelled drag of a list item is not saved as a new order; a drop is', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=about');
    await editorFrame(page);
    const { panel, ids, cleanup } = await twoPartners(page);
    const [a, b] = ids;
    const reorders = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/items/reorder')) reorders.push(req.postDataJSON());
    });
    // Drag B over the top of A (the list shows the new order live), then end the drag.
    // effect is the dropEffect the browser reports at dragend: 'none' after Escape or a
    // drop outside the list, 'move' after a drop on it. A script's own DataTransfer
    // always says 'none', so the 'move' case is given to the event directly.
    const drag = (effect) =>
      panel.evaluate(
        (root, { a, b, effect }) => {
          const liA = root.querySelector(`[data-item-id="${a}"]`);
          const handle = root.querySelector(`[data-item-id="${b}"] .list-editor__handle`);
          const dt = new DataTransfer();
          handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
          const r = liA.getBoundingClientRect();
          liA.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 4, clientY: r.top + 2 }));
          const end = new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt });
          if (effect !== 'none') Object.defineProperty(end, 'dataTransfer', { value: { dropEffect: effect } });
          handle.dispatchEvent(end);
        },
        { a, b, effect },
      );
    const order = () => panel.locator('.list-editor__item').evaluateAll((els) => els.map((el) => el.dataset.itemId));
    await drag('none');
    // Cancelled: the saved order is drawn again, and nothing is sent.
    const shown = await order();
    await page.waitForLoadState('networkidle');
    expect(reorders).toEqual([]);
    expect(shown.indexOf(a)).toBeLessThan(shown.indexOf(b));
    // Dropped on the list: the new order is saved.
    await drag('move');
    await expect.poll(() => reorders.length).toBe(1);
    const moved = reorders[0].itemIds.map(String);
    expect(moved.indexOf(b)).toBeLessThan(moved.indexOf(a));
    await cleanup();
  } finally {
    await admin.close();
  }
});

test('choosing the picture already in place keeps its framing', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const KEY = 'about.history.photo';
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const field = page.locator(`[data-editor-panel] [data-field="${KEY}"]`);
    // Use a recent picture, then move the point kept in view.
    await field.locator('.editor-recent__pick').first().click();
    await expect(field.locator('.editor-status')).toHaveText('Picture changed. Saved as a draft');
    const pad = field.locator('.editor-framing__pad');
    await pad.press('Home');
    await pad.press('Shift+ArrowLeft');
    await pad.press('Shift+ArrowLeft');
    await expect(field.locator('.editor-status')).toHaveText('Saved as a draft');
    await expect.poll(async () => (await blockNow(page, KEY)).current.focalX).toBe(30);
    // Choose the same picture again (its thumbnail is the pressed one).
    const put = page.waitForRequest(isBlockPut);
    const saved = page.waitForResponse((res) => isBlockPut(res.request()));
    await field.locator('.editor-recent__pick[aria-pressed="true"]').click();
    expect((await put).postDataJSON()).not.toHaveProperty('focalX', null);
    await saved;
    const now = await blockNow(page, KEY);
    expect([now.current.focalX, now.current.focalY]).toEqual([30, 50]);
    await discardDraft(page, KEY);
  } finally {
    await admin.close();
  }
});

test('the picture upload refuses a PDF before sending anything', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const KEY = 'about.history.photo';
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const field = page.locator(`[data-editor-panel] [data-field="${KEY}"]`);
    const uploads = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/admin/media') uploads.push(req.url());
    });
    await field.locator('input[type="file"]').setInputFiles({
      name: 'minutes.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'),
    });
    await expect(field.locator('.editor-status')).toHaveText('Choose a JPEG, PNG or WebP picture.');
    await page.waitForLoadState('networkidle');
    expect(uploads).toEqual([]);
    expect((await blockNow(page, KEY)).hasDraft).toBe(false);
  } finally {
    await admin.close();
  }
});

test('"Show more pictures" never draws a picture already in the grid', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const KEY = 'about.history.photo';
  const item = (n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, thumbUrl: '/media/missing?size=thumb', label: `Picture ${n}`, altText: `Picture ${n}`, kindLabel: 'Website image', width: 160, height: 120 });
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const field = page.locator(`[data-editor-panel] [data-field="${KEY}"]`);
    await expect(field.locator('.editor-recent')).toBeVisible();
    // Page 2 starts with page 1's last picture, as it does after an upload in the
    // picker pushed every picture one place down.
    const isPickerList = (url) => url.pathname === '/api/admin/media' && url.searchParams.get('filter') === 'picker';
    await page.route(isPickerList, (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== 'GET') return route.fallback();
      const pageNo = Number(url.searchParams.get('page'));
      const items = pageNo === 1 ? [item(1), item(2)] : [item(2), item(3)];
      return route.fulfill({ json: { items, page: pageNo, pageCount: 2, total: 3 } });
    });
    await field.getByRole('button', { name: 'See all pictures' }).click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog.locator('input[type="radio"]')).toHaveCount(2);
    await dialog.getByRole('button', { name: 'Show more pictures' }).click();
    await expect(dialog.locator(`input[type="radio"][value="${item(3).id}"]`)).toHaveCount(1);
    await expect(dialog.locator(`input[type="radio"][value="${item(2).id}"]`)).toHaveCount(1);
    await expect(dialog.locator('input[type="radio"]')).toHaveCount(3);
  } finally {
    await admin.close();
  }
});

test('Publish after a failed count does not say the page is up to date', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.route('**/api/admin/content/publish', (route) => (route.request().method() === 'POST' ? route.abort() : route.fallback()));
    await page.goto('/admin/website?page=about');
    await expect(page.frameLocator('iframe[data-editor-frame]').locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Couldn’t count the changes');
    await page.locator('[data-editor-publish]').click();
    await expect(page.locator('.toast--error .toast__text')).toBeVisible();
    await expect(page.getByText('Nothing to publish: this page is up to date.')).toHaveCount(0);
  } finally {
    await admin.close();
  }
});

test('with reduced motion, the framed page jumps to a part instead of scrolling smoothly', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    const inner = await (await page.locator('iframe[data-editor-frame]').elementHandle()).contentFrame();
    await inner.evaluate(() => {
      window.__scrolls = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function spy(opts) {
        window.__scrolls.push(opts);
        return original.call(this, opts);
      };
    });
    // "Other parts of Our mission": the framed page is scrolled to the part opened.
    await frame.locator('[data-cms-key="about.mission.heading"]').click();
    const panel = page.locator('[data-editor-panel]');
    const others = panel.locator('details.section-others');
    await others.locator('summary').click();
    await others.getByRole('button', { name: 'Our mission', exact: true }).click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Our mission');
    const scrolls = await inner.evaluate(() => window.__scrolls);
    expect(scrolls.length).toBeGreaterThan(0);
    for (const s of scrolls) expect(s?.behavior).not.toBe('smooth');
  } finally {
    await admin.close();
  }
});

test('Projects on the website: a click on a drag handle without moving changes nothing', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=projects');
    const handle = page.locator('[data-drag-handle]').first();
    await expect(handle).toBeVisible();
    await expect(page.locator('[data-projects-unsaved]')).toBeHidden();
    await handle.click();
    await expect(page.locator('[data-projects-unsaved]')).toBeHidden();
  } finally {
    await admin.close();
  }
});

test('Activity history: an expired session goes to sign-in, not into the panel', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page, context } = admin;
  try {
    await page.goto('/admin/activity');
    const link = page.locator('li[data-activity-id] a[data-panel-link]').first();
    await expect(link).toBeVisible();
    await context.clearCookies();
    await link.click();
    await page.waitForURL((url) => url.pathname === '/login', { timeout: 10_000 });
    const next = new URL(page.url()).searchParams.get('next');
    expect(next).toMatch(/^\/admin\/activity\?entry=\d+/);
    await expect(page.locator('[data-panel] input[type="password"]')).toHaveCount(0);
  } finally {
    await admin.close();
  }
});
