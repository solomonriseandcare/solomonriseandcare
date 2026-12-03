// "Help for free: share our message" in a real browser (final polish R41, Julian's
// call 29), the brand header (R40, D12) and the share page's accessibility:
//   - the share-sheet path: with navigator.canShare/share stubbed, Instagram's button
//     has the flyer File ready before the click, copies the caption, hands the File to
//     share() and then says "Caption copied: paste it in your post…";
//   - the window path: without file sharing, a small window with the flyer, the honest
//     line, Download flyer, Copy caption and Open Instagram; Escape closes it and focus
//     returns to the button; Facebook's window says Facebook takes no words;
//   - Copy link copies the link and says so;
//   - Website → Share kit → Make flyers draws three canvases with the as-of date of the
//     figure chosen, saves them, and the share page shows them; when the figure moves
//     on, the flyer is marked out of date;
//   - the header's full logo is at least 180 px wide and the sign-in page's icon at
//     least 24 px, at 390 and 1440 px;
//   - axe on the share page and the footer, at 390 and 1440 px.
//
// Set-up: desktop project at 1280 x 800 unless a test sets its own width. The share
// tests need no account: the Web Share API and the clipboard are replaced before any
// page script runs (stubSharing), so a test can see exactly what would have been
// shared or copied. The Share kit test signs in as the admin and, at its end, changes
// approved numbers in the database to make the saved flyers out of date.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { seriousViolations } from './helpers/axe.js';
import { closeDb, query } from './helpers/db.js';

test.afterAll(() => closeDb());

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

/** Stub the Web Share API and the clipboard before any page script runs. */
// `canShareFiles` picks the path under test: true is a phone whose share sheet takes
// files (navigator.canShare/share present), false a desktop browser without them.
async function stubSharing(page, { canShareFiles }) {
  await page.addInitScript((canShareFiles) => {
    window.__shared = [];
    window.__copied = [];
    window.__fileReadyAtClick = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => window.__copied.push(t) } });
    if (canShareFiles) {
      navigator.canShare = (data) => Array.isArray(data?.files) && data.files.length > 0;
      navigator.share = async (data) => {
        window.__shared.push({ names: data.files.map((f) => f.name), types: data.files.map((f) => f.type), sizes: data.files.map((f) => f.size) });
      };
    } else {
      delete Navigator.prototype.canShare;
      delete Navigator.prototype.share;
    }
    // Was the flyer already fetched when the click happened? (Safari needs share() to
    // run inside the click's user activation, so the fetch must come first.)
    document.addEventListener(
      'click',
      () => {
        window.__fileReadyAtClick = performance.getEntriesByType('resource').some((e) => /share-square\.png/.test(e.name) && e.responseEnd > 0);
      },
      true,
    );
  }, canShareFiles);
}

test('Instagram with file sharing: the flyer is ready before the click, the caption is copied, the share sheet gets the File', async ({ page }) => {
  await stubSharing(page, { canShareFiles: true });
  await page.goto('/about');
  const button = page.locator('footer [data-share] button[data-share-flyer="instagram"]');
  const fetchedFlyer = () => page.evaluate(() => performance.getEntriesByType('resource').some((e) => /share-(square|tall)\.png/.test(e.name)));
  // Not on load (slow 3G: no flyer for a visitor who never reaches the footer)...
  await page.waitForLoadState('load');
  expect(await fetchedFlyer()).toBe(false);
  // ...but as soon as the share section comes near the screen, before any click.
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeVisible();
  await expect.poll(fetchedFlyer).toBe(true);
  await button.click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(1);
  expect(await page.evaluate(() => window.__fileReadyAtClick)).toBe(true);
  const shared = await page.evaluate(() => window.__shared[0]);
  expect(shared.names).toEqual(['srca-flyer-square.png']);
  expect(shared.types).toEqual(['image/png']);
  expect(shared.sizes[0]).toBeGreaterThan(1000);
  const copied = await page.evaluate(() => window.__copied);
  expect(copied[0]).toMatch(/^Solomon Rise & Care Association works with families/);
  await expect(page.locator('footer [data-share-status]')).toHaveText('Caption copied: paste it in your post. Instagram and TikTok don’t let websites fill in a post for you.');
});

test('Instagram without file sharing: the window with the flyer, the honest line, Download, Copy caption and Open Instagram', async ({ page }) => {
  await stubSharing(page, { canShareFiles: false });
  await page.goto('/contact');
  const button = page.locator('footer button[data-share-flyer="instagram"]');
  await button.click();
  const dialog = page.locator('dialog[data-share-dialog]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('h2')).toHaveText('Share on Instagram');
  await expect(dialog.locator('h2')).toBeFocused();
  await expect(dialog).toContainText('Instagram and TikTok don’t let websites fill in a post for you.');
  await expect(dialog.locator('img.share-dialog__flyer')).toHaveAttribute('src', /share-square\.png|\/media\//);
  await expect(dialog.getByRole('link', { name: 'Download flyer' })).toHaveAttribute('download', 'srca-flyer-square.png');
  await expect(dialog.getByRole('link', { name: 'Open Instagram' })).toHaveAttribute('href', 'https://www.instagram.com/');
  await dialog.getByRole('button', { name: 'Copy caption' }).click();
  await expect(dialog.locator('[data-share-dialog-status]')).toHaveText('Caption copied');
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();

  // Facebook takes no words: its window says so and offers the caption.
  await page.locator('footer a[data-share-note="facebook"]').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Facebook adds the picture and title; write your own words or paste the caption.');
  await expect(dialog.getByRole('link', { name: 'Open Facebook' })).toHaveAttribute('href', /^https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?u=/);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('Copy link copies the link to share and says so; without JavaScript the link is shown as text', async ({ page, browser, baseURL }) => {
  await stubSharing(page, { canShareFiles: false });
  await page.goto('/');
  await page.locator('footer button[data-share-copy]').click();
  await expect(page.locator('footer [data-share-status]')).toHaveText('Link copied');
  expect((await page.evaluate(() => window.__copied))[0]).toMatch(/^https?:\/\/[^/]+\/$/);
  await expect(page.locator('footer [data-share-link-line]')).toBeHidden();

  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const noJs = await context.newPage();
  await noJs.goto('/');
  await expect(noJs.locator('footer #share-link')).toBeVisible();
  await expect(noJs.locator('footer a[href="/share#instagram"]')).toBeVisible();
  await noJs.goto('/share#instagram');
  await expect(noJs.locator('#instagram')).toContainText('Instagram doesn’t let websites fill in a post for you.');
  await context.close();
});

for (const width of [390, 1440]) {
  test(`the header's full logo is at least 180 px wide and the sign-in icon at least 24 px (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/about');
    const logo = page.locator('header .site-top__full');
    await expect(logo).toBeVisible();
    const box = await logo.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(180);
    expect(await logo.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.goto('/login');
    const icon = page.locator('.bare-brand__mark');
    if (await icon.count()) expect((await icon.boundingBox()).height).toBeGreaterThanOrEqual(24);
  });

  test(`the share page and footer pass axe (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/share');
    await expect(page.locator('.share-flyers img')).toHaveCount(3);
    expect(await seriousViolations(page)).toEqual([]);
    for (const b of await page.locator('footer .share__button:visible').all()) {
      const r = await b.boundingBox();
      expect(r.height).toBeGreaterThanOrEqual(44);
    }
  });
}

// A flyer carries a figure and the date it was true ("As of …"), so it stays honest
// when shared later. Once the figure moves on, the admin is told to make it again.
test('Share kit: make the three flyers with a figure and its date, save, see them on the share page; a changed figure marks them out of date', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  try {
    const { page } = admin;
    await page.goto('/admin/website?page=share-kit');
    const maker = page.locator('[data-flyer-maker]');
    await expect(maker).toBeVisible();
    // A figure with an "As of" line, the first such in the list.
    const options = await page.locator('#flyer-figure option').allInnerTexts();
    const withDate = options.findIndex((o) => /As of/.test(o));
    expect(withDate).toBeGreaterThan(0);
    await page.locator('#flyer-figure').selectOption({ index: withDate });
    const figureText = options[withDate];
    await page.locator('#flyer-headline').fill('Share our work today');
    await maker.getByRole('button', { name: 'Make flyers' }).click();
    await expect(page.locator('[data-flyer-previews] canvas')).toHaveCount(3);
    const sizes = await page.locator('[data-flyer-previews] canvas').evaluateAll((cs) => cs.map((c) => `${c.width}x${c.height}`));
    expect(sizes).toEqual(['1080x1080', '1080x1920', '1200x630']);
    // The as-of date is drawn: the canvas text calls carry it.
    const asOf = /\((As of [^)]+)\)/.exec(figureText)[1];
    const drawn = await page.locator('[data-flyer-previews] canvas').evaluateAll((cs) => cs.map((c) => c.flyerTexts ?? []));
    for (const texts of drawn) expect(texts).toContain(asOf);
    await maker.getByRole('button', { name: 'Save the three flyers' }).click();
    await page.waitForLoadState('load');
    await expect(page.locator('[data-flyer-size="square"] img')).toHaveAttribute('src', /^\/media\/[0-9a-f-]+\?size=full$/, { timeout: 15_000 });
    await expect(page.locator('[data-flyer-stale]')).toHaveCount(0);

    const flyerSrc = await page.locator('[data-flyer-size="link"] img').getAttribute('src');
    const visitor = await browser.newContext({ baseURL });
    const v = await visitor.newPage();
    await v.goto('/share');
    await expect(v.locator('.share-flyer img').nth(2)).toHaveAttribute('src', flyerSrc);
    await expect(v.locator('meta[property="og:image"]')).toHaveAttribute('content', new RegExp(`${flyerSrc.replace(/[?]/g, '\\?')}$`));
    await visitor.close();

    // The figure moves on: every approved value of its indicator is raised by one, behind
    const saved = await query("select value->'flyers'->'square'->>'figureId' as id from settings where key = 'share_kit'");
    const slot = saved[0].id;
    const kf = await query("select value from settings where key = 'key_figures'");
    const metricKey = (kf[0]?.value ?? [
      { id: 'education', metric: 'people_served' },
      { id: 'water', metric: 'wash_stations_built' },
      { id: 'jobs', metric: 'employees' },
    ]).find((f) => f.id === slot).metric;
    // the app (the values are not put back; later specs do not read these figures).
    // Every approved value of the indicator moves (integration: with seed phase 10 the
    // newest entry is often in another area than the figure's pillar, or outside its
    // latest period, so moving one entry did not always move the figure).
    await query(
      `update field_metric_values v set value = v.value + 1
         from field_reports fr, metric_definitions md
        where fr.id = v.report_id and fr.status = 'approved'
          and md.id = v.metric_definition_id and md.key = $1`,
      [metricKey],
    );
    await page.reload();
    await expect(page.locator('[data-flyer-size="square"] [data-flyer-stale]')).toBeVisible();
    await expect(page.locator('[data-flyer-size="square"] [data-flyer-stale]')).toContainText('Make it again');
    expect(await seriousViolations(page)).toEqual([]);
  } finally {
    await admin.close();
  }
});
