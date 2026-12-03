// The shared admin components in a real browser before any list is wired (FINAL_POLISH_PROMPT
// R3, R4): a fixture page drawn from the real partials (select-bar.ejs, detail-dialog.ejs,
// confirm.ejs, icons.ejs) with the real stylesheets and scripts from the running app,
// served at an /admin address by Playwright (page.route), so the module scripts load
// from the app's origin. The lists' own specs run tests/e2e/helpers/select-more.js
//
// Set-up: no database rows and no sign-in. Playwright intercepts three made-up /admin
// addresses (the list, the bulk POST and a dialog panel) and answers them from this file,
// so the page shares the app's origin and its CSP, stylesheets and module scripts are the
// real ones the server sends. Only the HTML in the middle is a fixture. What the tests
// prove: Select more works with the keyboard alone and posts the right ids, CSRF token
// and return address; it refuses to act with nothing ticked; the confirm dialog can be
// cancelled; the bar passes axe at two widths; and the detail dialog opens, takes focus,
// closes four ways and gives focus back (WCAG 2.4.3, 2.1.2).
// against the real screens once their lanes wire them.

import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { selectMoreKeyboard, selectMoreDone, selectMoreAxe } from './helpers/select-more.js';
import { seriousViolations } from './helpers/axe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PARTIALS = path.join(ROOT, 'src/views/partials/admin');
// The same function the real list routes call to build the bar's locals, so the fixture
// cannot drift from what the server draws (which actions, which list, the back address).
const { bulkBarLocals } = await import('../../src/admin/bulk.js');

const LIST = '/admin/__components/list';
const POST = '/admin/__components/bulk';
const NAMES = ['Ana Pita', 'Ben Kere', 'Cara Tome', 'Dan Sore', 'Eli Waka', 'Fay Rua'];
// Render one real admin partial with the locals every admin page has (a CSRF token and
// no flash message unless the test passes one).
const render = (file, locals) => ejs.renderFile(path.join(PARTIALS, file), { csrfToken: 'fixture-token', flash: null, ...locals });

// The fixture page: a six-row "Messages" table drawn from the real partials, the Select
// more bar, a detail panel and the confirm dialog. `url` is the address it is drawn for
// (it carries ?select=1 when selection is on); `flash` stands in for the status message
// the server shows after a redirect.
async function page(url, { flash = null } = {}) {
  const bulk = bulkBarLocals({ user: { roles: ['admin'] }, originalUrl: url }, 'messages', { post: POST, actions: ['move', 'archive', 'delete'] });
  const cells = await Promise.all(NAMES.map((name, i) => render('select-bar.ejs', { bulk, part: 'cell', id: i + 1, name })));
  const rows = NAMES.map((name, i) => `<tr class="table__row-link">${cells[i]}<th scope="row"><a href="${LIST}?person=${i + 1}#person" data-dialog-link="person-dialog" data-dialog-src="/admin/__components/panel/${i + 1}">${name}</a></th><td>Funder</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Components fixture</title>
<link rel="stylesheet" href="/css/admin.css"><link rel="stylesheet" href="/css/admin-components.css"><link rel="stylesheet" href="/css/tokens.css">
<script type="module" src="/js/admin/shell.js"></script><script type="module" src="/js/admin/select-more.js"></script><script type="module" src="/js/admin/detail-dialog.js"></script>
</head><body class="admin">${await render('icons.ejs', {})}
<main id="main" class="admin-main" tabindex="-1">${await render('status.ejs', { flash })}
<h1>Messages</h1>
<div class="list-head"><p class="list-count">${NAMES.length} messages</p>${await render('select-bar.ejs', { bulk, part: 'toggle' })}</div>
<div class="table-wrap"><table class="table"><caption class="visually-hidden">Messages</caption><thead><tr>${await render('select-bar.ejs', { bulk, part: 'head' })}<th scope="col">Name</th><th scope="col">Type</th></tr></thead><tbody>${rows}</tbody></table></div>
${await render('select-bar.ejs', { bulk })}
<section class="detail-panel" id="person" data-dialog-panel="person-dialog"><h2 class="visually-hidden">Person</h2><p>Choose someone.</p></section>
${await render('detail-dialog.ejs', { id: 'person-dialog', param: 'person', srcTemplate: '/admin/__components/panel/{id}', listHref: LIST, variant: 'card', label: 'Person' })}
</main>${await render('confirm.ejs', {})}</body></html>`;
}

// `posted` collects every body the bar sends, so a test can assert both what was sent and
// that a cancelled or refused action sent nothing.
test.describe('Select more and the detail dialog (fixture)', () => {
  let posted = [];
  test.beforeEach(async ({ page: p }) => {
    posted = [];
    await p.route(/\/admin\/__components\/list(\?.*)?$/, async (route) => {
      const u = new URL(route.request().url());
      route.fulfill({ status: 200, contentType: 'text/html', body: await page(u.pathname + u.search) });
    });
    await p.route(/\/admin\/__components\/bulk$/, async (route) => {
      posted.push(route.request().postData());
      route.fulfill({ status: 200, contentType: 'text/html', body: await page(LIST, { flash: { type: 'success', message: '2 archived.' } }) });
    });
    await p.route(/\/admin\/__components\/panel\/\d+$/, (route) => {
      const id = Number(route.request().url().split('/').pop());
      route.fulfill({ status: 200, contentType: 'text/html', body: `<h2 id="person-title">${NAMES[id - 1]}</h2><p>Funder, joined in 2025.</p><p><a href="#">A link inside</a></p>` });
    });
  });

  // The whole keyboard path (R3): the POST carries the ticked ids, the CSRF token and a
  // `back` address limited to the real list's own path (an open redirect guard: the
  // fixture's own address is not accepted), and the status message comes back as a toast.
  test('keyboard: Tab to Select more, Space on two boxes, Enter on Archive, the dialog answered', async ({ page: p }) => {
    const { ids, focusHidden } = await selectMoreKeyboard(p, { path: LIST, action: 'archive', ticks: 2 });
    expect(ids).toEqual(['1', '2']);
    expect(focusHidden, 'no box or action hidden under the bar').toEqual([]);
    expect(posted).toHaveLength(1);
    const body = new URLSearchParams(posted[0]);
    expect(body.get('action')).toBe('archive');
    expect(body.getAll('ids')).toEqual(['1', '2']);
    expect(body.get('_csrf')).toBe('fixture-token');
    expect(body.get('back'), 'only the list’s own address (the fixture is not it)').toBe('/admin/inquiries');
    await expect(p.locator('[data-toast]')).toContainText('2 archived.');
  });

  // With nothing ticked an action must explain itself in the live count line instead of
  // opening the dialog or posting. Select all counts every row and the confirm question
  // carries the number. Done drops ?select from the address.
  test('nothing ticked: the actions say why instead of sending; Select all; Done unticks and refocuses', async ({ page: p }) => {
    await selectMoreKeyboard(p, { path: LIST, ticks: 1 });
    await p.locator('[data-select-all]').check();
    await expect(p.locator('[data-bulk-count]')).toHaveText(`${NAMES.length} selected`);
    await expect(p.locator('button[value="archive"]')).toHaveAttribute('data-confirm', /Archive 6 messages\?/);
    await p.locator('[data-select-all]').uncheck();
    await expect(p.locator('[data-bulk-count]')).toHaveText('None selected');
    await p.locator('button[value="archive"]').click({ force: true }); // aria-disabled: Playwright would wait
    await expect(p.locator('#admin-confirm')).toBeHidden();
    await expect(p.locator('[data-bulk-count]')).toHaveText('Choose at least one message first.');
    expect(posted).toHaveLength(0);
    await p.locator('input[data-select-item]').first().check();
    await selectMoreDone(p);
    expect(new URL(p.url()).searchParams.has('select')).toBe(false);
  });

  // Escape on the confirm dialog is a real "no": nothing reaches the server.
  test('cancelling the confirm dialog sends nothing', async ({ page: p }) => {
    await selectMoreKeyboard(p, { path: LIST, action: 'archive', ticks: 1, dialog: 'cancel' });
    expect(posted).toHaveLength(0);
  });

  // Boxes, Select all and the sticky bar must pass axe (serious and critical) and the 24 px
  // target size at a phone width and a desktop width.
  test('axe on ?select=1 at phone and desktop widths', async ({ page: p }) => {
    expect(await selectMoreAxe(p, LIST)).toEqual([]);
  });

  // The detail dialog (R4): it is a real <dialog> named by its heading, focus goes to that
  // heading, and Escape, Close, a click on the backdrop and the browser's Back button all
  // close it. The address carries ?person= while it is open so Back works and the link can
  // be shared; focus returns to the link that opened it.
  test('the detail dialog: opens on click with focus on its heading; Escape, Close and the backdrop close it; focus returns; Back closes', async ({ page: p }) => {
    await p.goto(LIST);
    await expect(p.locator('#person')).toBeHidden();
    const link = p.locator('a[data-dialog-link]').nth(1);
    await link.click();
    const dialog = p.locator('#person-dialog');
    await expect(dialog).toBeVisible();
    await expect(p.locator('#person-title')).toBeFocused();
    await expect(dialog).toHaveAttribute('aria-labelledby', 'person-title');
    expect(new URL(p.url()).searchParams.get('person')).toBe('2');
    await p.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(link).toBeFocused();
    await expect.poll(() => new URL(p.url()).searchParams.has('person')).toBe(false);

    await link.press('Enter');
    await expect(dialog).toBeVisible();
    await p.locator('[data-dialog-close]').click();
    await expect(dialog).toBeHidden();
    await expect(link).toBeFocused();

    await link.click();
    await expect(dialog).toBeVisible();
    expect(await seriousViolations(p)).toEqual([]);
    await p.mouse.click(5, 5); // the backdrop
    await expect(dialog).toBeHidden();

    await link.click();
    await expect(dialog).toBeVisible();
    await p.goBack();
    await expect(dialog).toBeHidden();
  });

  // After a Save the server redirects to the list with ?person=N and draws the panel
  // itself. The dialog must open at once with the status message inside it, and closing
  // it must take the address back to the plain list.
  test('an item drawn by the server (after a redirect) opens at once, with the status message inside', async ({ page: p }) => {
    await p.route(/\/admin\/__components\/item$/, async (route) => {
      const html = (await page(LIST, { flash: { type: 'success', message: 'Saved.' } })).replace(
        '<h2 class="visually-hidden">Person</h2><p>Choose someone.</p>',
        '<h2 id="person-title">Cara Tome</h2><p>Drawn by the server.</p>',
      );
      route.fulfill({ status: 200, contentType: 'text/html', body: html });
    });
    await p.goto('/admin/__components/item');
    const dialog = p.locator('#person-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-dialog-status]')).toHaveText('Saved.');
    await expect(p.locator('#person-title')).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // The dialog's close event (which rewrites the address) runs just after it hides.
    await expect.poll(() => new URL(p.url()).pathname).toBe(LIST);
  });
});
