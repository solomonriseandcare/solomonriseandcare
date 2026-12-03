// Reports and documents (final polish R-DOCS, Julian's item 34), as a Website editor
// uses it: Website → Reports & documents → Add a document (a PDF under "Financial
// statements and audits", 2025, a date and a description); before it is put on the
// website a visitor neither sees it nor can download it; after, the visitor finds it
// under its kind and year with "PDF, … KB" in the link's name; Move up; Take off and
// it is gone. The same flow runs with JavaScript off and keyboard only. A wrong-type
// upload shows its error with focus on the summary. Axe (WCAG 2.0/2.1/2.2 A and AA) on
// the list, the form with errors and Accountability at 390 and 1440 px, with documents
// of three kinds so the section's jump list (and at 1440 px its two columns) is checked.
// Since DECISIONS §152 (Julian, 2026-12-03) the public list is Accountability's Reports
// and documents section (#reports-and-documents), not a page of its own: the old
// address /about/reports lands there, and the Website editor edits the section's words
// and finds its documents on Accountability (the last two tests).
//
// Set-up: the editor test account in its own desktop context (any width), and a
// separate signed-out visitor context for every public check, so "not on the website"
// is tested from the outside. The PDFs come from tests/helpers/pdf-fixtures.js (a clean
// PDF and a PNG to disguise as one). Each run's titles carry a tag (js / nojs and the
// time) so the two passes and earlier runs never match each other's documents.

import { test, expect, devices } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signIn } from './helpers/auth.js';
import { cleanPdf, tinyPng } from '../helpers/pdf-fixtures.js';

const WIDTHS = [
  { name: 'phone', viewport: { width: 390, height: 844 } },
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
];
// The same WCAG rule sets as helpers/axe.js, but here every impact fails the test.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function staff(browser, baseURL, { javaScriptEnabled = true, viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({ ...devices['Desktop Chrome'], viewport, baseURL, javaScriptEnabled });
  const page = await context.newPage();
  await signIn(page, 'editor');
  return { context, page };
}

async function visitorContext(browser, baseURL) {
  const context = await browser.newContext({ baseURL });
  return { context, page: await context.newPage() };
}

// Unlike seriousViolations(), this fails on any axe violation, minor ones included.
async function axe(page, what) {
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = result.violations.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}): ${n.target.join(' ')}`));
  expect(found, `axe on ${what}`).toEqual([]);
}

const pdfFile = (name) => ({ name, mimeType: 'application/pdf', buffer: cleanPdf() });

/** Fill and send the Add form (mouse-free: focus and keys only). */
// The keyboard is used for every field (focus + type) because the JavaScript-off pass
// must prove the form needs no mouse; only the file and the date box are set directly,
// since a file chooser and a native date picker cannot be driven by typing.
async function addDocument(page, { title, category = 'financial_statement', year = '2025', date = '2025-06-30', description }) {
  await page.locator('#doc-file').setInputFiles(pdfFile(`${title}.pdf`));
  await page.locator('#doc-title').focus();
  await page.keyboard.type(title);
  await page.locator(`#doc-category-${category}`).focus();
  await page.keyboard.press('Space');
  await page.locator('#doc-year').focus();
  await page.keyboard.type(year);
  await page.locator('#doc-date').fill(date);
  await page.locator('#doc-description').focus();
  await page.keyboard.type(description);
  await page.getByRole('button', { name: 'Add document' }).focus();
  await Promise.all([page.waitForURL(/\/admin\/website\/documents(\?[^#]*)?#doc-\d+$/), page.keyboard.press('Enter')]);
  return Number(/#doc-(\d+)$/.exec(page.url())[1]);
}

/** Press a row's button by keyboard and wait for the page to come back at the row. */
async function rowButton(page, id, name) {
  const button = page.locator(`#doc-${id}`).getByRole('button', { name: new RegExp(`^${name}\\s*:`) });
  await button.focus();
  await Promise.all([page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() }), page.keyboard.press('Enter')]);
  await page.waitForLoadState();
  expect(page.url()).toMatch(new RegExp(`#doc-${id}$`));
}

// Open Accountability as a signed-out visitor, run `fn` there, then close the context.
async function publicReports(browser, baseURL, fn) {
  const { context, page } = await visitorContext(browser, baseURL);
  try {
    await page.goto('/about/accountability');
    return await fn(page);
  } finally {
    await context.close();
  }
}

// The same flow twice: with the screen's script, and with JavaScript off, where every
// button is a plain form POST that redirects back to the row (#doc-N).
for (const mode of [
  { name: 'with JavaScript', javaScriptEnabled: true },
  { name: 'with JavaScript off, keyboard only', javaScriptEnabled: false },
]) {
  test(`add, publish, move and take off a document (${mode.name})`, async ({ browser, baseURL }) => {
    const { context, page } = await staff(browser, baseURL, { javaScriptEnabled: mode.javaScriptEnabled });
    const tag = `${mode.javaScriptEnabled ? 'js' : 'nojs'}-${Date.now().toString(36)}`;
    const first = `Statements ${tag} A`;
    const second = `Statements ${tag} B`;
    try {
      // Website → the "Reports & documents" tab → Add a document.
      await page.goto('/admin/website');
      const tab = page.locator('[data-admin-tabs]').getByRole('link', { name: 'Reports & documents' });
      await tab.focus();
      await Promise.all([page.waitForURL('**/admin/website/documents'), page.keyboard.press('Enter')]);
      const add = page.getByRole('link', { name: 'Add a document' }).first();
      await add.focus();
      await Promise.all([page.waitForURL('**/admin/website/documents/new'), page.keyboard.press('Enter')]);
      const id = await addDocument(page, { title: first, description: `Board-approved statements (${tag}).` });
      await expect(page.locator(`#doc-${id}`)).toContainText('Not on the website');
      const mediaHref = await page.locator(`#doc-${id} .web-docs__name a`).getAttribute('href');

      // The file's own address must also be closed, not only the listing: a draft document
      // is not public even to someone who guesses its link.
      // Before publishing: not on the page, and the PDF answers 404 to a visitor.
      await publicReports(browser, baseURL, async (visitor) => {
        await expect(visitor.locator('main')).not.toContainText(first);
        expect((await visitor.request.get(mediaHref)).status()).toBe(404);
      });

      await rowButton(page, id, 'Put on the website');
      await expect(page.locator(`#doc-${id}`)).toContainText('On the website');
      if (mode.javaScriptEnabled) await expect(page.locator(`#doc-${id} [data-doc-action="unpublish"]`)).toBeFocused();

      // The visitor finds it in Accountability's section, under its kind, then 2025, with
      // the size in the link's name.
      await publicReports(browser, baseURL, async (visitor) => {
        const section = visitor.locator('#reports-and-documents #documents-financial-statement');
        const year = section.locator('.reports-year', { has: visitor.locator('h4', { hasText: /^2025$/ }) });
        await expect(year.getByRole('link', { name: new RegExp(`^${first} PDF, \\d+ KB$`) })).toBeVisible();
        expect((await visitor.request.get(mediaHref)).status()).toBe(200);
      });

      // A second one in the same group (newer date, so listed first), then Move up.
      await page.goto('/admin/website/documents/new');
      const id2 = await addDocument(page, { title: second, date: '2025-09-30', description: `Audit report (${tag}).` });
      const titles = () => page.locator('#section-financial-statement, [aria-labelledby="docs-financial_statement"]').locator('.web-docs__name').allInnerTexts();
      const order = async () => (await titles()).filter((t) => t.includes(tag));
      expect(await order()).toEqual([second, first]);
      await rowButton(page, id, 'Move up');
      expect(await order()).toEqual([first, second]);
      if (mode.javaScriptEnabled) await expect(page.locator(`#doc-${id} [data-doc-action="down"]`)).toBeFocused();

      // Take off: gone at once.
      await rowButton(page, id, 'Take off the website');
      await publicReports(browser, baseURL, async (visitor) => {
        await expect(visitor.locator('main')).not.toContainText(first);
        expect((await visitor.request.get(mediaHref)).status()).toBe(404);
      });
      expect(id2).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
}

// The server checks the file's bytes, not its name or MIME type: a PNG named .pdf is
// refused. A refused form comes back with an error summary that takes focus (WCAG 3.3.1)
// and asks for the file again, because a browser never re-fills a file input.
test('a wrong-type upload shows its error with focus on the summary (JavaScript off)', async ({ browser, baseURL }) => {
  const { context, page } = await staff(browser, baseURL, { javaScriptEnabled: false });
  try {
    await page.goto('/admin/website/documents/new');
    await page.locator('#doc-file').setInputFiles({ name: 'photo.pdf', mimeType: 'application/pdf', buffer: tinyPng() });
    await page.locator('#doc-title').fill('Not really a PDF');
    await page.locator('#doc-category-policy').check();
    await Promise.all([page.waitForLoadState('load'), page.getByRole('button', { name: 'Add document' }).click()]);
    const summary = page.locator('#doc-errors');
    await expect(summary).toBeFocused();
    await expect(summary.getByRole('link')).toContainText('must be PDF files');
    await expect(page.locator('#doc-file-error')).toContainText('Choose the PDF again');
  } finally {
    await context.close();
  }
});

for (const w of WIDTHS) {
  test(`axe at ${w.viewport.width} px: the list, the form with errors, the public page`, async ({ browser, baseURL }) => {
    const { context, page } = await staff(browser, baseURL, { viewport: w.viewport });
    try {
      // Published documents of three kinds, so the list and the page have rows and
      // Accountability draws the jump list (JUMP_LIST_FROM) and, at 1440 px, its sticky
      // two-column layout: axe checks those too.
      const stamp = Date.now().toString(36);
      for (const category of ['financial_statement', 'governance', 'policy']) {
        await page.goto('/admin/website/documents/new');
        const id = await addDocument(page, { title: `Axe ${w.name} ${category} ${stamp}`, category, description: 'For the accessibility check.' });
        await rowButton(page, id, 'Put on the website');
      }
      await axe(page, `the list at ${w.viewport.width}`);

      await page.goto('/admin/website/documents/new');
      await page.locator('#doc-category-annual_report').check();
      await page.getByRole('button', { name: 'Add document' }).click();
      await expect(page.locator('#doc-errors')).toBeVisible();
      await axe(page, `the form with errors at ${w.viewport.width}`);

      const visitor = await browser.newContext({ baseURL, viewport: w.viewport });
      try {
        const v = await visitor.newPage();
        await v.goto('/about/accountability');
        await expect(v.locator('#reports-and-documents .reports-section').first()).toBeVisible();
        const jump = v.locator('#reports-and-documents nav.reports-jump');
        await expect(jump).toBeVisible();
        await expect(jump.getByRole('link')).not.toHaveCount(0);
        if (w.viewport.width >= 960) {
          // The jump list beside the documents, not above them.
          const [list, kinds] = await Promise.all([jump.boundingBox(), v.locator('#reports-and-documents .reports-sections').boundingBox()]);
          expect(list.x + list.width).toBeLessThanOrEqual(kinds.x);
        }
        await axe(v, `/about/accountability at ${w.viewport.width}`);
      } finally {
        await visitor.close();
      }
    } finally {
      await context.close();
    }
  });
}

// The old address of the separate page (2026-12-02 to 2026-12-03) lands a visitor on
// Accountability's section, scrolled to it with its heading clear of the top bar; the
// About menu and the footer have no Reports tab.
test('the old /about/reports address lands on Accountability’s Reports and documents section', async ({ browser, baseURL }) => {
  const { context, page } = await visitorContext(browser, baseURL);
  try {
    const response = await page.goto('/about/reports?utm_source=e2e');
    expect(response.request().redirectedFrom()?.url()).toMatch(/\/about\/reports\?utm_source=e2e$/);
    expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe('/about/accountability?utm_source=e2e#reports-and-documents');
    const heading = page.locator('#reports-and-documents h2');
    await expect(heading).toBeInViewport();
    // Not hidden under the sticky top bar.
    const [bar, top] = await Promise.all([page.locator('header.site-top').boundingBox(), heading.boundingBox()]);
    expect(top.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
    await expect(page.locator('a[href^="/about/reports"]')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// The Website editor edits the section on Accountability: no separate page in its list,
// a document not yet on the website is listed there (marked) and opens the documents
// summary, and a word of the section ("Asking for a document") is edited in place.
test('the Website editor finds the documents and edits their words on Accountability', async ({ browser, baseURL }) => {
  const { context, page } = await staff(browser, baseURL);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/admin/website/documents/new');
    const title = `Editor draft ${Date.now().toString(36)}`;
    const id = await addDocument(page, { title, description: 'Not on the website yet.' });

    await page.goto('/admin/website?page=accountability');
    // The page list has Accountability and no Reports and documents.
    await expect(page.locator('a[href="/admin/website?page=accountability"]').first()).toBeVisible();
    await expect(page.locator('a[href="/admin/website?page=reports"]')).toHaveCount(0);
    const frame = page.frameLocator('iframe[data-editor-frame]');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');

    // The unpublished document, marked, in the section; clicking it opens the summary.
    const row = frame.locator(`#reports-and-documents .reports-section [data-cms-source="document:${id}"]`);
    await expect(row).toContainText(title);
    await expect(row.locator('.cms-badge--hidden')).toHaveText('Not on the website');
    await row.locator('.doc-item__description').click();
    const panel = page.locator('[data-editor-panel]');
    await expect(panel.locator('h2.web-panel__title')).toHaveText('Reports and documents');
    await expect(panel.locator('[data-doc-summary]')).toContainText('not');

    // A word of the section, edited in place: the page follows as you type.
    await frame.locator('[data-cms-key="reports.request.heading"]').click();
    await expect(panel.locator('.web-panel__where')).toContainText('Part of “Asking for a document”');
    const field = panel.locator('[data-field="reports.request.heading"]');
    const input = field.getByLabel('Text', { exact: true });
    await input.fill('Ask us for a document');
    await expect(frame.locator('[data-cms-key="reports.request.heading"]')).toContainText('Ask us for a document');
    await expect(field.locator('.editor-status')).toHaveText('Saved as a draft');
    // Undo: back to the website's version, nothing left to publish from this test.
    await field.locator('details.editor-more > summary').click();
    await field.getByRole('button', { name: 'Undo my changes' }).click();
    await page.locator('#admin-confirm [data-confirm-ok]').click();
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
