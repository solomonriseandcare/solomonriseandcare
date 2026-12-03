// The shared admin components of the final polish (FINAL_POLISH_PROMPT D1, D3; R3, R4):
// the Select more partial in each of its parts, the confirmation page partial, the
// detail dialog partial, the pure helpers of select-more.js and detail-dialog.js, the
// new sprite icons, and the CSP rules (no inline script, style or handler). The
// behaviour in a browser is tests/e2e/helpers/select-more.js, run by each list's lane.

// Set-up: no database and no app. The EJS partials are rendered directly with
// ejs.renderFile and fixed locals (a fake CSRF token), and the browser modules'
// helpers are imported straight from public/js/admin, so this file runs quickly and
// fails only on the components themselves.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { parse } from 'node-html-parser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VIEWS = path.join(ROOT, 'src/views/partials/admin');
const { bulkBarLocals, bulkConfirmChoice } = await import('../../src/admin/bulk.js');
const selectMore = await import('../../public/js/admin/select-more.js');
const detailDialog = await import('../../public/js/admin/detail-dialog.js');

const admin = { id: 1, roles: ['admin'] };
const render = (file, locals) => ejs.renderFile(path.join(VIEWS, file), { csrfToken: 'tok-123', ...locals });
const barFor = (url, actions = ['move', 'archive', 'delete']) => bulkBarLocals({ user: admin, originalUrl: url }, 'messages', { post: '/admin/inquiries/bulk', actions });

/** The CSP (src/app.js): no inline script, no style attribute, no inline event handler. */
// The site's Content-Security-Policy forbids inline script, style and event handlers;
// a partial that used one would simply not work in a browser, so it is caught here.
function assertCspSafe(html, label) {
  const doc = parse(html);
  assert.equal(doc.querySelectorAll('script').length, 0, `${label}: no script`);
  assert.equal(doc.querySelectorAll('style').length, 0, `${label}: no style element`);
  for (const el of doc.querySelectorAll('*')) {
    for (const name of Object.keys(el.attributes)) {
      assert.ok(name.toLowerCase() !== 'style', `${label}: no style= on <${el.rawTagName}>`);
      assert.ok(!/^on/i.test(name), `${label}: no ${name}= handler`);
    }
  }
}

// The partial draws in parts (toggle, header cell, row cell, box, bar). Without
// JavaScript the toggle is a plain link to ?select=1, every checkbox joins the one bar
// form through its form attribute (no nested forms), names are escaped, and the count
// is a live status for screen readers. Someone with no usable action gets nothing.
describe('Select more partial (select-bar.ejs)', () => {
  test('off: the toggle is a link to ?select=1 with the filters kept; boxes and bar drawn hidden', async () => {
    const bulk = barFor('/admin/inquiries?show=new&kind=funder');
    const toggle = parse(await render('select-bar.ejs', { bulk, part: 'toggle' })).querySelector('a[data-select-toggle]');
    assert.equal(toggle.getAttribute('href'), '/admin/inquiries?show=new&kind=funder&select=1');
    assert.equal(toggle.textContent.trim(), 'Select more');
    assert.ok(toggle.classList.contains('button'), 'a secondary button');
    assert.ok(toggle.querySelector('use[href="#i-select"]'));

    const bar = parse(await render('select-bar.ejs', { bulk })).querySelector('form#bulk-form');
    assert.ok(bar.hasAttribute('hidden'));
    const cell = parse(await render('select-bar.ejs', { bulk, part: 'cell', id: 41, name: 'Ana Pita' })).querySelector('td');
    assert.ok(cell.hasAttribute('hidden'));
  });

  test('on (?select=1): Done; a labelled box per row joined to the one form; the bar with its actions', async () => {
    const bulk = barFor('/admin/inquiries?select=1&show=spam');
    const toggle = parse(await render('select-bar.ejs', { bulk, part: 'toggle' })).querySelector('a');
    assert.equal(toggle.textContent.trim(), 'Done');
    assert.equal(toggle.getAttribute('href'), '/admin/inquiries?show=spam');

    const cell = parse(await render('select-bar.ejs', { bulk, part: 'cell', id: 41, name: 'Ana <Pita>' }));
    const box = cell.querySelector('input[type="checkbox"]');
    assert.equal(cell.querySelector('td').hasAttribute('hidden'), false);
    assert.equal(box.getAttribute('form'), 'bulk-form');
    assert.equal(box.getAttribute('name'), 'ids');
    assert.equal(box.getAttribute('value'), '41');
    assert.equal(cell.querySelector('label .visually-hidden').innerHTML, 'Choose Ana &lt;Pita&gt;', 'the name is escaped');
    const li = parse(await render('select-bar.ejs', { bulk, part: 'box', id: 7, name: 'Ben' }));
    assert.equal(li.querySelector('label.select-box input').getAttribute('form'), 'bulk-form');
    const head = parse(await render('select-bar.ejs', { bulk, part: 'head' }));
    assert.equal(head.querySelector('th').getAttribute('scope'), 'col');
    assert.match(head.querySelector('[data-select-all-label]').textContent, /Select all on this page/);

    const html = await render('select-bar.ejs', { bulk });
    const bar = parse(html).querySelector('form#bulk-form');
    assert.equal(bar.hasAttribute('hidden'), false);
    assert.equal(bar.getAttribute('method'), 'post');
    assert.equal(bar.getAttribute('action'), '/admin/inquiries/bulk');
    assert.equal(bar.querySelector('input[name="_csrf"]').getAttribute('value'), 'tok-123');
    assert.equal(bar.querySelector('input[name="back"]').getAttribute('value'), '/admin/inquiries?show=spam');
    assert.equal(bar.querySelector('[data-bulk-count]').getAttribute('role'), 'status');
    assert.deepEqual(bar.querySelectorAll('select[name="to"] option').map((o) => o.getAttribute('value')), ['new', 'replied', 'spam']);
    assert.equal(bar.querySelector('label[for="bulk-form-to"]').textContent, 'Move to');
    assert.deepEqual(bar.querySelectorAll('button[name="action"]').map((b) => [b.getAttribute('value'), b.textContent.trim()]), [['move', 'Move'], ['archive', 'Archive'], ['delete', 'Delete']]);
    const archive = bar.querySelector('button[value="archive"]');
    assert.equal(archive.getAttribute('data-confirm'), 'Archive the chosen messages? They move to Archived, where you can unarchive them.');
    assert.equal(archive.getAttribute('data-confirm-template'), 'Archive {count}? They move to Archived, where you can unarchive them.');
    const del = bar.querySelector('button[value="delete"]');
    assert.ok(del.classList.contains('button--danger'));
    assert.equal(del.hasAttribute('data-confirm'), false, 'its confirmation page asks instead');
    assert.equal(bar.querySelector('a[data-select-done]').getAttribute('href'), '/admin/inquiries?show=spam');
    assert.equal(parse(html).querySelectorAll('form form').length, 0, 'no form nests');
    assertCspSafe(html, 'bar');
  });

  test('a person with no usable action gets nothing at all', async () => {
    const bulk = bulkBarLocals({ user: { roles: ['viewer'] }, originalUrl: '/admin/inquiries' }, 'messages', { post: '/x' });
    for (const part of ['toggle', 'head', 'cell', 'all', 'box', 'bar']) {
      assert.equal((await render('select-bar.ejs', { bulk, part, id: 1, name: 'x' })).trim(), '', part);
    }
  });
});

// Cancel is focused first, so pressing Enter by habit does not delete anything.
describe('the confirmation page partial (bulk-confirm.ejs)', () => {
  test('posts the same choice with confirmed=1 and the token; the action first, Cancel focused', async () => {
    const choice = bulkConfirmChoice({ user: admin, query: { action: 'delete', ids: ['3', '4'], back: '/admin/inquiries?show=new' } }, 'messages');
    const html = await render('bulk-confirm.ejs', { choice, post: '/admin/inquiries/bulk', names: ['Ana', 'Ben <b>'] });
    const form = parse(html).querySelector('form');
    assert.equal(form.getAttribute('method'), 'post');
    assert.equal(form.querySelector('input[name="_csrf"]').getAttribute('value'), 'tok-123');
    assert.equal(form.querySelector('input[name="action"]').getAttribute('value'), 'delete');
    assert.deepEqual(form.querySelectorAll('input[name="ids"]').map((i) => i.getAttribute('value')), ['3', '4']);
    assert.equal(form.querySelector('input[name="confirmed"]').getAttribute('value'), '1');
    assert.equal(form.querySelector('input[name="back"]').getAttribute('value'), '/admin/inquiries?show=new');
    assert.deepEqual(form.querySelectorAll('li').map((li) => li.innerHTML), ['Ana', 'Ben &lt;b&gt;']);
    const [go, cancel] = form.querySelectorAll('.button-row > *');
    assert.equal(go.textContent.trim(), 'Delete 2 messages');
    assert.ok(go.classList.contains('button--danger'));
    assert.equal(cancel.getAttribute('href'), '/admin/inquiries?show=new');
    assert.ok(cancel.hasAttribute('autofocus'));
    assertCspSafe(html, 'confirm');
  });
});

// A native <dialog>, closed until the script opens it, labelled by its heading, with a
// status line for loading messages.
describe('the detail dialog partial (detail-dialog.ejs)', () => {
  test('a closed <dialog> with a named Close button, a status line and a body', async () => {
    const html = await render('detail-dialog.ejs', { id: 'message-dialog', param: 'message', srcTemplate: '/admin/team/help/{id}/panel', listHref: '/admin/team/help', variant: 'full', label: 'Message' });
    const d = parse(html).querySelector('dialog');
    assert.equal(d.hasAttribute('open'), false);
    assert.ok(d.classList.contains('detail-dialog--full'));
    assert.equal(d.getAttribute('data-param'), 'message');
    assert.equal(d.getAttribute('data-src-template'), '/admin/team/help/{id}/panel');
    assert.equal(d.getAttribute('aria-labelledby'), 'message-dialog-label');
    assert.equal(d.querySelector('#message-dialog-label').textContent, 'Message');
    assert.equal(d.querySelector('button[data-dialog-close]').textContent.trim(), 'Close');
    assert.equal(d.querySelector('[data-dialog-status]').getAttribute('role'), 'status');
    assert.ok(d.querySelector('[data-dialog-body]'));
    assertCspSafe(html, 'dialog');
    const card = parse(await render('detail-dialog.ejs', { id: 'person-dialog', param: 'person' })).querySelector('dialog');
    assert.ok(card.classList.contains('detail-dialog--card'));
  });
});

// The pure functions of the two scripts, plus a source scan: no eval, no inline handlers
// or styles set from script, and the dialog's single innerHTML is the panel HTML fetched
// from this site (same-origin), never text built from data.
describe('the browser modules’ helpers', () => {
  test('select-more.js: counts, confirm questions, the address', () => {
    assert.equal(selectMore.countText(0), 'None selected');
    assert.equal(selectMore.countText(3), '3 selected');
    assert.equal(selectMore.fillConfirm('Archive {count}?', 1, 'message', 'messages'), 'Archive 1 message?');
    assert.equal(selectMore.fillConfirm('Archive {count}?', 4, 'message', 'messages'), 'Archive 4 messages?');
    assert.equal(selectMore.withSelect('/admin/inquiries?show=new', true), '/admin/inquiries?show=new&select=1');
    assert.equal(selectMore.withSelect('/admin/inquiries?select=1&show=new#list', false), '/admin/inquiries?show=new#list');
  });

  test('detail-dialog.js: the address with and without the item, the panel address', () => {
    assert.equal(detailDialog.withParam('/admin/team/help?page=2#message', 'message', 'ab-12'), '/admin/team/help?page=2&message=ab-12');
    assert.equal(detailDialog.withoutParam('/admin/team/help?message=ab-12&page=2', 'message'), '/admin/team/help?page=2');
    assert.equal(detailDialog.withoutParam('/admin/team?person=4', 'person'), '/admin/team');
    assert.equal(detailDialog.srcFor('/admin/team/{id}/panel', '4/../x'), '/admin/team/4%2F..%2Fx/panel');
    assert.equal(detailDialog.holdsItem(null), false);
  });

  test('neither module has an inline handler, eval or innerHTML built from data other than a same-origin fetch', () => {
    for (const file of ['select-more.js', 'detail-dialog.js']) {
      const js = readFileSync(path.join(ROOT, 'public/js/admin', file), 'utf8');
      assert.doesNotMatch(js, /\beval\(|new Function\(|setAttribute\(\s*['"]on/i, file);
      assert.doesNotMatch(js, /\.style\.[a-z]+\s*=|setAttribute\(\s*['"]style/i, file);
    }
    const dialogJs = readFileSync(path.join(ROOT, 'public/js/admin/detail-dialog.js'), 'utf8');
    assert.equal((dialogJs.match(/innerHTML\s*=/g) ?? []).length, 1, 'only the fetched panel HTML');
    assert.match(dialogJs, /credentials: 'same-origin'/);
  });
});

describe('icons and styles', () => {
  test('the new sprite icons (DS 7.9) are in the sprite', async () => {
    const html = await render('icons.ejs', {});
    const ids = parse(html).querySelectorAll('symbol').map((s) => s.id);
    for (const id of ['i-select', 'i-trash', 'i-restore', 'i-pin', 'i-lock', 'i-mail', 'i-phone', 'i-draft', 'i-calendar', 'i-share']) assert.ok(ids.includes(id), id);
    assert.equal(new Set(ids).size, ids.length, 'each id once');
  });

  test('admin-components.css: focus is never hidden under the bar; the dialog locks the page behind', () => {
    const css = readFileSync(path.join(ROOT, 'public/css/admin-components.css'), 'utf8');
    assert.match(css, /html:has\(\.bulk-bar:not\(\[hidden\]\)\)\s*\{\s*scroll-padding-bottom/);
    assert.match(css, /body:has\(dialog\.detail-dialog\[open\]\)\s*\{\s*overflow: hidden/);
    assert.match(css, /\.select-box \{[^}]*min-width: 2\.75rem;[^}]*min-height: 2\.75rem/, '44 px targets');
  });
});

// A tab can be declared with `pending: true` before its screen exists, so lanes could
// work in parallel; while pending it stays hidden everywhere.
describe('tabs declared before their screens (final polish F9)', () => {
  test('a pending tab is hidden from the area tabs and the screen helpers until its lane drops the flag', async () => {
    const { tabsFor, tabPending } = await import('../../src/admin/nav.js');
    const projects = await import('../../src/admin/nav/projects.js');
    const inquiries = await import('../../src/admin/nav/inquiries.js');
    const { projectTabs } = await import('../../src/admin/review-helpers.js');
    const { inquiryTabs } = await import('../../src/admin/inquiries-screen.js');
    const admin = { id: 1, roles: ['admin'] };
    // While pending (the projects and email/report lanes build these screens).
    for (const [area, key] of [
      [projects.item, 'drafts'],
      [projects.item, 'deleted'],
      [inquiries.item, 'reports'],
    ]) {
      if (!tabPending(area, key)) continue; // the lane built it: nothing to hide any more
      const shown = tabsFor(admin, { ...area, tabs: area.tabs.map((t) => ({ ...t, capabilities: [...t.capabilities] })) }, area.href).map((t) => t.key);
      assert.ok(!shown.includes(key), `${key} is hidden while pending`);
    }
    // Without the flag the same tab shows (what the lane gets by deleting it).
    const ready = { ...projects.item, tabs: projects.item.tabs.map((t) => ({ ...t, pending: false })) };
    assert.ok(tabsFor(admin, ready, '/admin/projects').some((t) => t.key === 'drafts'));
    assert.ok(projectTabs({}, { showDrafts: true, showDeleted: true }).some((t) => t.key === 'deleted'));
    assert.ok(inquiryTabs('all', 0, { showReports: true }).some((t) => t.key === 'reports'));
  });
});
