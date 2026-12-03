// The Website screen (brief §2.4; DECISIONS "Website editor"), as the owner uses it:
// a part of the page (one block: a heading, a paragraph, a picture; or one list;
// amendment I1) is outlined with its name on hover; clicking it opens that one part in
// the panel, with its section's other parts folded under it; typing updates the page
// and the "unpublished changes" count;
// Preview shows the page at laptop and phone widths; About's partners are added in
// their list and published; Donate's Give online address is set and published. The
// public side is read in a separate visitor context.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

async function editorFrame(page) {
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
  return frame;
}

async function publish(page) {
  await page.locator('[data-editor-publish]').click();
  const dialog = page.locator('[data-publish-dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-publish-confirm]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
}

async function visitor(browser, baseURL, path, fn) {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await page.goto(path);
    return await fn(page);
  } finally {
    await context.close();
  }
}

test('one part at a time is outlined and opened; typing updates the page and the count; Preview at phone width', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');

    // Hover: one box over that block only (not its whole section), with its name.
    const body = frame.locator('[data-cms-key="about.mission.body"]');
    await body.hover();
    await expect(frame.locator('.cms-part-box--hover .cms-part-box__tag')).toHaveText('Edit: Our mission');
    const [boxH, bodyH] = await Promise.all([
      frame.locator('.cms-part-box--hover').evaluate((el) => el.getBoundingClientRect().height),
      body.evaluate((el) => el.getBoundingClientRect().height),
    ]);
    expect(boxH).toBeLessThan(bodyH + 20);
    await frame.locator('[data-cms-key="about.mission.heading"]').hover();
    await expect(frame.locator('.cms-part-box--hover .cms-part-box__tag')).toHaveText('Edit: Section heading');

    // Click: that one field opens, focused, with its section as context and the
    // section's other parts folded under it.
    await frame.locator('[data-cms-key="about.mission.heading"]').click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Section heading');
    await expect(panel.locator('.web-panel__where')).toContainText('Part of “Our mission”');
    await expect(panel.locator('[data-field]')).toHaveCount(1);
    const others = panel.locator('details.section-others');
    await expect(others).not.toHaveAttribute('open', '');
    await others.locator('summary').click();
    await others.getByRole('button', { name: 'Our mission', exact: true }).click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Our mission');
    await expect(panel.locator('[data-field="about.mission.body"]')).toHaveCount(1);
    await frame.locator('[data-cms-key="about.mission.heading"]').click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Section heading');
    const heading = panel.locator('[data-field="about.mission.heading"]').getByLabel('Text', { exact: true });
    await expect(heading).toBeFocused();
    await heading.fill('Our mission today');
    await expect(frame.locator('[data-cms-key="about.mission.heading"]')).toContainText('Our mission today');
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');

    // Preview: the page as it will be, without the editing outlines or ribbon.
    await page.locator('[data-editor-preview]').click();
    const dialog = page.locator('[data-preview-dialog]');
    await expect(dialog).toBeVisible();
    const previewFrame = dialog.frameLocator('[data-preview-frame]');
    await expect(previewFrame.locator('h2#about-mission-heading')).toHaveText('Our mission today');
    await expect(previewFrame.locator('.draft-ribbon')).toHaveCount(0);
    await dialog.locator('[data-preview-width="phone"]').click();
    await expect(dialog.locator('[data-preview-frame]')).toHaveCSS('width', '390px');
    await dialog.locator('[data-preview-close]').click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-editor-preview]')).toBeFocused();

    // Undo my changes: back to the website's version, nothing to publish.
    const field = panel.locator('[data-field="about.mission.heading"]');
    await field.locator('details.editor-more > summary').click();
    await field.getByRole('button', { name: 'Undo my changes' }).click();
    await page.locator('#admin-confirm [data-confirm-ok]').click();
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
    expect(errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('Home’s map tour is "From projects" and points to Projects on the website', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'editor', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=home');
    const frame = await editorFrame(page);
    await frame.locator('[data-cms-source="map_tour:all"]').first().dispatchEvent('click');
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('From projects');
    await expect(panel.getByRole('link', { name: 'Open Projects on the website' })).toHaveAttribute('href', '/admin/website?page=projects');
  } finally {
    await admin.close();
  }
});

test('About’s partners: add one in its list, publish, and visitors see it', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=about');
    await editorFrame(page);
    const panel = page.locator('[data-editor-panel]');
    await panel.locator('[data-editor-everything]').click();
    await panel.getByRole('button', { name: /^Current partners \(/ }).click();
    await panel.getByRole('button', { name: 'Add an item' }).click();
    const item = panel.locator('.list-editor__item').last();
    await item.locator('[data-item-field="name"]').getByLabel('Text', { exact: true }).fill('Test Partner Trust');
    await expect(item.locator('[data-item-field="name"] .editor-status')).toHaveText('Saved as a draft');
    await item.locator('[data-item-field="website"]').getByLabel('Web address', { exact: true }).fill('https://partner.example.org');
    await expect(item.locator('[data-item-field="website"] .editor-status')).toHaveText('Saved as a draft');
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');
    await publish(page);
    const link = await visitor(browser, baseURL, '/about', async (p) => {
      const a = p.locator('.partner a.partner__name');
      return { text: (await a.innerText()).trim(), href: await a.getAttribute('href') };
    });
    expect(link.href).toBe('https://partner.example.org');
    expect(link.text).toContain('Test Partner Trust');
  } finally {
    await admin.close();
  }
});

test('Donate’s Give online: set the address, publish, the button appears; empty hides it', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const button = (p) => p.locator('.giving-note a.button');
  try {
    await page.goto('/admin/website?page=donate');
    const frame = await editorFrame(page);
    await frame.locator('.giving-note .cms-badge--hidden').click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Address the “Give online” button opens');
    const address = panel.locator('[data-field="donate.give_online.link"]').getByLabel('Web address', { exact: true });
    await address.fill('http://not-secure.example.org');
    await expect(panel.locator('[data-field="donate.give_online.link"] .editor-status')).toContainText('https://');
    await address.fill('https://give.example.org/srca');
    await expect(panel.locator('[data-field="donate.give_online.link"] .editor-status')).toHaveText('Saved as a draft');
    await publish(page);
    expect(await visitor(browser, baseURL, '/get-involved/donate', (p) => button(p).getAttribute('href'))).toBe('https://give.example.org/srca');
    await address.fill('');
    await expect(panel.locator('[data-field="donate.give_online.link"] .editor-status')).toHaveText('Saved as a draft');
    await publish(page);
    expect(await visitor(browser, baseURL, '/get-involved/donate', (p) => button(p).count())).toBe(0);
  } finally {
    await admin.close();
  }
});

test('on a phone, tapping a part brings its panel into view, and "Back to the page" returns', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'editor', { baseURL });
  const { page } = admin;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    await frame.locator('[data-cms-key="about.mission.heading"]').click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Section heading');
    await expect(panel.locator('h2.web-panel__title')).toBeInViewport();
    await panel.getByRole('button', { name: 'Back to the page' }).click();
    await expect(page.locator('[data-editor-stage]')).toBeInViewport();
  } finally {
    await admin.close();
  }
});

test('Header & footer: only the parts on every page can be chosen; the page between is a short dimmed stand-in', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=header-footer');
    const frame = await editorFrame(page);
    await expect(frame.locator('html.cms-chrome-only')).toHaveCount(1);
    await expect(frame.locator('main#main')).toHaveAttribute('inert', '');
    // The footer is in view without scrolling past the whole page.
    const footer = frame.locator('footer [data-cms-part^="block:global."]').first();
    await expect(footer).toBeAttached();
    const top = await footer.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(top).toBeLessThan(900);
    await footer.click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('.web-panel__where')).toContainText('On every page');
    await expect(panel.locator('[data-field]')).toHaveCount(1);
  } finally {
    await admin.close();
  }
});

test('with the keyboard: each part is one Tab stop and Enter opens it', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'editor', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=about');
    const frame = await editorFrame(page);
    const heading = frame.locator('[data-cms-key="about.mission.heading"]');
    const body = frame.locator('[data-cms-key="about.mission.body"]');
    await expect(heading).toHaveAttribute('tabindex', '0');
    await heading.focus();
    await expect(frame.locator('.cms-part-box--hover .cms-part-box__tag')).toHaveText('Edit: Section heading');
    await page.keyboard.press('Tab');
    await expect(body).toBeFocused();
    await page.keyboard.press('Enter');
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Our mission');
    await expect(panel.locator('[data-field="about.mission.body"] [contenteditable="true"]')).toBeFocused();
    await expect(frame.locator('.cms-part-box--selected')).toBeVisible();
  } finally {
    await admin.close();
  }
});

test('Accountability: from the documents heading, one button opens the documents (even before there are any)', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    await page.goto('/admin/website?page=accountability');
    const frame = await editorFrame(page);
    await frame.locator('[data-cms-key="accountability.documents.heading"]').first().click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('[data-field="accountability.documents.heading"]')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Add or change the documents' }).click();
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Reports and documents');
    await expect(panel.locator('[data-doc-add]')).toBeVisible();
    // R-DOCS: a summary and a link to the screen that manages the documents.
    await expect(panel.locator('[data-doc-summary]')).toHaveText(/on the website|No documents yet/);
    await expect(panel.getByRole('link', { name: 'Open Reports & documents' })).toHaveAttribute('href', '/admin/website/documents');
  } finally {
    await admin.close();
  }
});
