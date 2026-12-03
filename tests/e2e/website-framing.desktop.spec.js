// Picture framing in the new admin (Julian, 2026-12-02: "when editing the website and
// changing photos ... choose what part of the photo is shown on the website"; DECISIONS
// §62 and §100): one control (public/js/admin/framing.js) in three places.
//
//   1. The Website editor: change the picture beside About's history (choose one
//      already uploaded), move the point kept in view by clicking the picture and with
//      the arrow keys, watch the page and the place's crop preview follow, Preview it
//      at laptop and phone widths, Publish, and read the public page's object-position
//      on a desktop and on a phone. Then frame it again, publish, and Undo that from
//      Activity history: the earlier framing is back on the website.
//   2. Projects on the website: Framing opens the picture a project's cards show; Done
//      and Save put it on the project's banner. The project's Website section: choose a
//      different cover, frame it at once, Save, and the banner shows the new cover with
//      that framing. Two projects whose cover is the same picture: Done on one fills
//      both, and Save frames the picture once.
//   3. A project's Website section after a refused Save: a cover chosen through
//      "upload one" is still there and chosen; "No cover" clears the cover; a Save
//      with no cover radio checked keeps it.
//
// Centre, pressed from the keyboard, leaves focus on the picture (both places). On a
// phone, a swipe over the picture scrolls: tests/e2e/website-framing.spec.js.
//
// The public side is read by a visitor in a context of its own.
//
// Set-up: the admin test account in a 1280 x 800 desktop context; projects are made
// through + New project where a test needs its own. Framing is stored with the picture
// (a focal point as two percentages) and drawn on the public site as CSS
// object-position, so the public checks read the computed object-position of the <img>.
// Why it matters: the same photo is cropped to different shapes (a circle on About, a
// card, a banner); without a chosen point a face can be cut off on one of them.

import { test, expect } from '@playwright/test';
import { createProject, staffSession } from './helpers/admin.js';
import { closeDb, query } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
test.afterAll(closeDb);

// The CMS image beside About's history; on the public page it is img.about-story__img.
const KEY = 'about.history.photo';
const PUBLIC_IMG = 'img.about-story__img';

async function editorFrame(page) {
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
  return frame;
}

const objectPosition = (locator) => locator.evaluate((el) => getComputedStyle(el).objectPosition);

/** What a visitor's browser draws: the picture's address and its object-position. */
async function visitorSees(browser, baseURL, path, selector, viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ baseURL, viewport });
  try {
    const page = await context.newPage();
    await page.goto(path);
    const img = page.locator(selector).first();
    await expect(img).toBeAttached();
    return { src: await img.getAttribute('src'), position: await objectPosition(img) };
  } finally {
    await context.close();
  }
}

// Publish through the dialog; its summary must mention the framing, so the owner sees
// that a framing change is part of what goes live.
async function publishFrom(page, button) {
  await button.click();
  const dialog = page.locator('[data-publish-dialog]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('framed');
  await dialog.locator('[data-publish-confirm]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
}

test('the Website editor: change a picture, choose what stays in view, Preview, Publish, and Undo in Activity', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const before = await visitorSees(browser, baseURL, '/about', PUBLIC_IMG);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/admin/website?page=about');
    let frame = await editorFrame(page);
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    const panel = page.locator('[data-editor-panel]');
    const field = panel.locator(`[data-field="${KEY}"]`);

    // The picture on the page now is shown as its framing, open, with this place's
    // own shape: a circle.
    const framing = field.locator('fieldset.editor-framing');
    await expect(framing.locator('legend')).toHaveText('What stays in view');
    await expect(framing.locator('.editor-framing__crop--round figcaption')).toHaveText('On the page');
    // Opening the part puts focus on the picture itself, so the arrow keys frame it at once.
    await expect(framing.locator('.editor-framing__pad')).toBeFocused();

    // Choose one already uploaded: the new picture's framing is drawn and takes focus.
    await field.locator('.editor-recent__pick').first().click();
    await expect(field.locator('.editor-status')).toHaveText('Picture changed. Saved as a draft');
    const pad = field.locator('.editor-framing__pad');
    await expect(pad).toBeFocused();
    await expect(pad.locator('img')).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\?size=thumb$/);
    const pageImg = frame.locator(`img[data-cms-key="${KEY}"]`);
    await expect(pageImg).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\?size=full$/);
    const words = field.locator('.editor-framing__words');
    await expect(words).toContainText('The usual framing');

    // Click on the picture: the point moves there.
    await pad.scrollIntoViewIfNeeded();
    const box = await pad.boundingBox();
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.85);
    await expect(words).toContainText('towards the left, towards the bottom');
    // Centre with the keyboard: it hides once the point is centred, and focus goes to
    // the picture, not to the page.
    const centre = field.getByRole('button', { name: 'Centre' });
    await centre.focus();
    await page.keyboard.press('Enter');
    await expect(words).toContainText('on the centre: 50% across, 50% down');
    await expect(centre).toBeHidden();
    await expect(pad).toBeFocused();
    // The keyboard: Home centres it, arrows move it by 1 (Shift: by 10).
    await pad.press('Home');
    await pad.press('ArrowRight');
    await pad.press('ArrowRight');
    await pad.press('Shift+ArrowDown');
    await pad.press('Shift+ArrowDown');
    await expect(words).toHaveText('Keeps the part towards the bottom: 52% across, 70% down in view.');
    await expect(field.getByLabel('Across')).toHaveValue('52');
    await expect(field.getByLabel('Down')).toHaveValue('70');
    // The place's crop preview and the page in the middle follow.
    await expect(field.locator('.editor-framing__crop img')).toHaveCSS('object-position', '52% 70%');
    expect(await objectPosition(pageImg)).toBe('52% 70%');
    await expect(field.locator('.editor-status')).toHaveText('Saved as a draft');
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');

    // A draft: visitors still see the old picture, framed as before.
    expect(await visitorSees(browser, baseURL, '/about', PUBLIC_IMG)).toEqual(before);

    // Preview: the page exactly as it will look, at laptop and phone widths.
    await page.locator('[data-editor-preview]').click();
    const preview = page.locator('[data-preview-dialog]');
    await expect(preview).toBeVisible();
    const previewImg = page.frameLocator('iframe[data-preview-frame]').locator(PUBLIC_IMG);
    await expect(previewImg).toHaveCSS('object-position', '52% 70%');
    await preview.locator('[data-preview-width="phone"]').click();
    await expect(preview.locator('[data-preview-width="phone"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(previewImg).toHaveCSS('object-position', '52% 70%');
    await publishFrom(page, preview.locator('[data-preview-publish]'));

    // Live: on a desktop and on a phone.
    const desktop = await visitorSees(browser, baseURL, '/about', PUBLIC_IMG);
    expect(desktop.src).toMatch(/^\/media\/[0-9a-f-]{36}\?size=/);
    expect(desktop.position).toBe('52% 70%');
    expect((await visitorSees(browser, baseURL, '/about', PUBLIC_IMG, { width: 390, height: 844 })).position).toBe('52% 70%');

    // Frame it again and publish; then Undo that change in Activity history.
    await page.reload();
    frame = await editorFrame(page);
    await frame.locator(`[data-cms-key="${KEY}"]`).click();
    await expect(field.locator('.editor-framing__words')).toContainText('52% across, 70% down');
    await field.locator('.editor-framing__pad').focus();
    await page.keyboard.press('Shift+ArrowUp');
    await expect(field.locator('.editor-framing__words')).toContainText('52% across, 60% down');
    await expect(field.locator('.editor-status')).toHaveText('Saved as a draft');
    await publishFrom(page, page.locator('[data-editor-publish]'));
    expect((await visitorSees(browser, baseURL, '/about', PUBLIC_IMG)).position).toBe('52% 60%');

    const [change] = await query(
      `select a.id from audit_log a join content_blocks b on a.entity_type = 'content_block' and a.entity_id = b.id::text
        where a.action = 'content.publish' and b.key = $1 order by a.id desc limit 1`,
      [KEY],
    );
    await page.goto(`/admin/activity/${change.id}`);
    await page.getByRole('button', { name: 'Undo this change' }).click();
    await page.locator('[data-confirm-ok]').click();
    await expect(page.locator('.toast--error')).toHaveCount(0);
    await expect.poll(async () => (await visitorSees(browser, baseURL, '/about', PUBLIC_IMG)).position, { timeout: 35_000 }).toBe('52% 70%');
    expect(errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('project pictures: Framing in Projects on the website, and a new cover framed on the project page', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  // A project with at least two photos visitors may see, so a different cover can be chosen.
  const [pick] = await query(
    `select r.project_id as id, p.slug from media m
       join field_reports r on r.id = m.report_id and r.status = 'approved'
       join v_media_public_usable u on u.media_id = m.id
       join projects p on p.id = r.project_id and p.is_published
      where m.kind = 'field_photo' and m.deleted_at is null
      group by r.project_id, p.slug having count(*) >= 2 order by r.project_id limit 1`,
  );
  expect(pick, 'the demo data has a project with two approved photos').toBeTruthy();
  const banner = '.page-hero__bg-img';
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    // --- Projects on the website ----------------------------------------------------
    await page.goto('/admin/website?page=projects');
    const row = page.locator(`tr[data-project-row="${pick.id}"]`);
    const thumbSrc = await row.locator('[data-project-thumb]').getAttribute('src');
    const pictureId = /\/media\/([0-9a-f-]{36})/.exec(thumbSrc)[1];
    const open = row.getByRole('button', { name: /^Framing/ });
    await open.click();
    const dialog = page.locator('dialog.web-frame-dialog');
    await expect(dialog).toBeVisible();
    // Its card, its map card and its banner, the shapes the website crops it to.
    await expect(dialog.locator('.editor-framing__crop figcaption')).toHaveText(['Project card', 'Map card on a phone', 'Banner on a computer', 'Banner on a phone']);
    const pad = dialog.locator('.editor-framing__pad');
    await expect(pad).toBeFocused();
    // Centre in the dialog keeps focus in it, on the picture.
    await pad.press('Shift+ArrowLeft');
    await dialog.getByRole('button', { name: 'Centre' }).focus();
    await page.keyboard.press('Space');
    await expect(dialog.locator('.editor-framing__words')).toContainText('50% across, 50% down');
    await expect(pad).toBeFocused();
    await pad.press('Home');
    for (let i = 0; i < 3; i += 1) await pad.press('Shift+ArrowLeft');
    await pad.press('Shift+ArrowUp');
    await expect(dialog.locator('.editor-framing__words')).toContainText('20% across, 40% down');
    await expect(dialog.locator('.editor-framing__crop img').first()).toHaveCSS('object-position', '20% 40%');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await expect(row.locator('[data-project-thumb]')).toHaveCSS('object-position', '20% 40%');
    await expect(page.locator('[data-projects-unsaved]')).toBeVisible();
    await page.locator('[data-editor-toolbar] button[type="submit"]').click();
    await expect(page.getByText('Saved. The website shows it now.')).toBeVisible();
    await expect(page.locator(`tr[data-project-row="${pick.id}"] [data-project-thumb]`)).toHaveCSS('object-position', '20% 40%');

    const shown = await visitorSees(browser, baseURL, `/projects/${pick.slug}`, banner);
    expect(shown.src).toContain(pictureId);
    expect(shown.position).toBe('20% 40%');

    // --- The project's Website section: a different cover, framed in the same Save ---
    await page.goto(`/admin/projects/${pick.id}#website`);
    const candidates = page.locator('#proj-cover input[data-cover-radio]');
    let coverId = null;
    for (let i = 0; i < (await candidates.count()); i += 1) {
      const value = await candidates.nth(i).getAttribute('value');
      if (value && value !== pictureId) {
        coverId = value;
        await candidates.nth(i).check({ force: true });
        break;
      }
    }
    expect(coverId, 'another approved photo to choose').toBeTruthy();
    const framing = page.locator('#proj-framing');
    await expect(framing).toBeVisible();
    await expect(framing).toHaveAttribute('data-cover-framing', coverId);
    const coverPad = framing.locator('.editor-framing__pad');
    await expect(coverPad.locator('img')).toHaveAttribute('src', new RegExp(`/media/${coverId}\\?size=thumb`));
    // A cover's shapes: its cards and its banner (the map tour's card never shows it).
    await expect(framing.locator('.editor-framing__crop figcaption')).toHaveText(['Project card', 'Banner on a computer', 'Banner on a phone']);
    await coverPad.focus();
    await coverPad.press('Home');
    await coverPad.press('Shift+ArrowRight');
    await coverPad.press('Shift+ArrowRight');
    await expect(page.locator('#proj-focal-x')).toHaveValue('70');
    await expect(page.locator('#proj-focal-y')).toHaveValue('50');
    await expect(framing.locator('.editor-framing__crop img').first()).toHaveCSS('object-position', '70% 50%');
    await page.locator('[data-savebar] button[type="submit"]').click();
    await page.waitForLoadState();
    // Only errors a person can see: the page also carries a hidden, empty consent-form
    // error slot ([data-consent-form-error]) whenever a picture's consent can be recorded.
    await expect(page.locator('.toast--error:visible, .notice--error:visible')).toHaveCount(0);
    await expect(page.locator('#proj-focal-x')).toHaveValue('70');

    const cover = await visitorSees(browser, baseURL, `/projects/${pick.slug}`, banner);
    expect(cover.src).toContain(coverId);
    expect(cover.position).toBe('70% 50%');
    expect(errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

// A refused Save redraws the form from what was posted. The cover picked through
// "upload one" is not one of the page's ready-made radios, so the redraw must add it
// back and keep it chosen, or the owner would lose their choice without noticing.
test('a project’s cover after a refused Save: an uploaded cover stays chosen; no radio keeps the cover; “No cover” clears it', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const liveCover = async (id) =>
    (await query('select pv.cover_media_id from projects p join project_versions pv on pv.id = p.published_version_id where p.id = $1', [id]))[0]?.cover_media_id ?? null;
  const save = async () => {
    await Promise.all([page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() }), page.locator('[data-savebar] button[type="submit"]').click()]);
    await page.waitForLoadState();
  };
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createProject(page, { name: `Cover refusal e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    await page.goto(`/admin/projects/${id}#website`);

    // "upload one" (the media picker): choose a website image already uploaded.
    await page.locator('[data-cover-upload]').click();
    const picker = page.locator('dialog[open]');
    await picker.getByLabel('Show').selectOption('site_image');
    const first = picker.locator('fieldset label').first();
    await expect(first).toBeVisible();
    await first.click();
    await picker.getByRole('button', { name: 'Use this picture' }).click();
    await expect(picker).toHaveCount(0);
    const chosen = page.locator('#proj-cover input[data-cover-radio]:checked');
    const pictureId = await chosen.getAttribute('value');
    expect(pictureId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.locator('#proj-framing')).toHaveAttribute('data-cover-framing', pictureId);

    // A framing number out of range: refused, in the app's own words; the uploaded
    // picture is still offered and chosen, with its framing.
    await page.locator('#proj-focal-x').fill('150');
    await save();
    await expect(page.locator('#form-errors')).toContainText('Use a whole number from 0 to 100.');
    await expect(page.locator('#proj-framing-error')).toHaveText('Use a whole number from 0 to 100.');
    await expect(page.locator(`#proj-cover input[value="${pictureId}"]`)).toBeChecked();
    await expect(page.locator('#proj-framing')).toBeVisible();
    await expect(page.locator('#proj-framing')).toHaveAttribute('data-cover-framing', pictureId);
    expect(await liveCover(id)).toBeNull();

    // Fixed: the uploaded picture is the cover, framed.
    await page.locator('#proj-focal-x').fill('30');
    await save();
    await expect(page.locator('.toast--error:visible, .notice--error:visible')).toHaveCount(0);
    expect(await liveCover(id)).toBe(pictureId);
    const [framed] = await query('select focal_x, focal_y from media where id = $1', [pictureId]);
    expect([framed.focal_x, framed.focal_y]).toEqual([30, 50]);

    // A Save in which no cover radio is checked keeps the cover.
    await page.evaluate(() => {
      for (const r of document.querySelectorAll('[data-cover-radio]')) r.checked = false;
    });
    await save();
    await expect(page.locator('.toast--error:visible, .notice--error:visible')).toHaveCount(0);
    expect(await liveCover(id)).toBe(pictureId);

    // "No cover" posts its empty value: the cover is cleared, and nothing about
    // framing is sent.
    await page.locator('#proj-cover input[data-cover-radio][value=""]').check({ force: true });
    await expect(page.locator('#proj-framing')).toBeHidden();
    await save();
    await expect(page.locator('.toast--error:visible, .notice--error:visible')).toHaveCount(0);
    expect(await liveCover(id)).toBeNull();
    await expect(page.locator('#proj-cover input[data-cover-radio][value=""]')).toBeChecked();
    const [kept] = await query('select focal_x, focal_y from media where id = $1', [pictureId]);
    expect([kept.focal_x, kept.focal_y]).toEqual([30, 50]);
    expect(errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

// Framing belongs to the picture, not to the project: two projects with the same cover
// share it, and one Save writes it once.
test('Projects on the website: two projects showing the same picture follow one framing, saved once', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const today = new Date().toISOString().slice(0, 10);
  const ids = [];
  let picture = null;
  let was = null;
  try {
    // Two projects (not shown on the website) whose cover is the same library picture.
    const stamp = Date.now();
    for (const letter of ['A', 'B']) {
      const { id } = await createProject(page, { name: `Shared picture ${letter} e2e ${stamp}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today, published: false, example: false });
      ids.push(id);
    }
    [{ id: picture }] = await query(
      `select m.id from media m join v_media_public_usable u on u.media_id = m.id
        where m.kind = 'site_image' and m.deleted_at is null order by m.created_at, m.id limit 1`,
    );
    [was] = await query('select focal_x, focal_y from media where id = $1', [picture]);
    for (const id of ids) {
      const [v] = await query('insert into project_versions (project_id, version_no, summary, cover_media_id) values ($1, 1, $2, $3) returning id', [id, 'The same picture.', picture]);
      await query('update projects set published_version_id = $1, draft_version_id = $1 where id = $2', [v.id, id]);
    }
    const audits = async () => Number((await query(`select count(*)::int as n from audit_log where action = 'media.update' and entity_id = $1 and reason = 'Framing set in Projects on the website'`, [picture]))[0].n);
    const before = await audits();

    await page.goto('/admin/website?page=projects');
    const [rowA, rowB] = ids.map((id) => page.locator(`tr[data-project-row="${id}"]`));
    for (const row of [rowA, rowB]) await expect(row.locator('[data-project-thumb]')).toHaveAttribute('src', new RegExp(`/media/${picture}\\?size=thumb`));

    // Framing on A: Done fills B too, since the framing belongs to the picture.
    await rowA.getByRole('button', { name: /^Framing/ }).click();
    const dialog = page.locator('dialog.web-frame-dialog');
    const pad = dialog.locator('.editor-framing__pad');
    await expect(pad).toBeFocused();
    await pad.press('Home');
    for (let i = 0; i < 3; i += 1) await pad.press('Shift+ArrowLeft');
    await pad.press('Shift+ArrowUp');
    await expect(dialog.locator('.editor-framing__words')).toContainText('20% across, 40% down');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    for (const row of [rowA, rowB]) await expect(row.locator('[data-project-thumb]')).toHaveCSS('object-position', '20% 40%');
    await expect(rowB.locator(`input[name="rows[${ids[1]}][focalX]"]`)).toHaveValue('20');
    await expect(rowB.locator(`input[name="rows[${ids[1]}][focalY]"]`)).toHaveValue('40');

    // Save: framed once, and no word of anyone else's change.
    await page.locator('[data-editor-toolbar] button[type="submit"]').click();
    await expect(page.getByText('Saved. The website shows it now.')).toBeVisible();
    await expect(page.getByText(/Someone changed|show the same picture/)).toHaveCount(0);
    const [now] = await query('select focal_x, focal_y from media where id = $1', [picture]);
    expect([now.focal_x, now.focal_y]).toEqual([20, 40]);
    expect(await audits()).toBe(before + 1);
    for (const id of ids) await expect(page.locator(`tr[data-project-row="${id}"] [data-project-thumb]`)).toHaveCSS('object-position', '20% 40%');
    expect(errors).toEqual([]);
  } finally {
    // Leave the demo picture and the project list as they were.
    if (picture && was) await query('update media set focal_x = $1, focal_y = $2 where id = $3', [was.focal_x, was.focal_y, picture]);
    if (ids.length) await query('update projects set is_example = true where id = any($1::bigint[])', [ids]);
    await admin.close();
  }
});
