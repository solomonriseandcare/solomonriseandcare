// The admin shell (brief §2.1, §2.12; admin-shell.md §15.1): who can open the admin,
// the sidebar each role sees (order and words hard-coded from the brief; hrefs and
// capabilities read from the area modules and can(), because each area's owner moves
// its own item from an interim to a final address), the page header and tabs, the
// shell on every screen, the "arrives later" placeholder and the Admin guide.
//
// Each person gets a ready-made session row, which goes through the real session
// store, loadUser and role guards exactly as a browser's cookie would.

// Set-up: one database (plain seed) and the app; five people with different roles are
// made once in before(). The shell is the frame around every admin screen: the sidebar
// (src/admin/nav.js, ADMIN_NAV), the page header partial, the Menu button for phones,
// the skip link, the confirm dialog and the toast region. These tests treat nav.js as
// the source of truth for addresses and capabilities and the brief for words and
// order, so a role change made in one place but not the other shows up here.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import express from 'express';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { ROOT_DIR } = await import('../../src/config.js');
const { ADMIN_NAV, adminLinks, canOpen, areaForPath, tabsFor, initials, roleLabel } = await import('../../src/admin/nav.js');
const { renderMarkdown } = await import('../../src/routes/admin/guide.js');

// Brief §2.1, in order: the words staff see.
// The sidebar's words, typed from the brief on purpose: if nav.js renames an item, this
// fails, because staff training and the Admin guide use these names.
const SIDEBAR = [
  ['dashboard', 'Dashboard'],
  ['inquiries', 'Inquiries'],
  ['projects', 'Projects'],
  ['website', 'Website'],
  ['board', 'University board'],
  ['team', 'Team'],
  ['activity', 'Activity history'],
  ['data', 'Data'],
  ['spending', 'Spending & traffic'],
  ['settings', 'Settings'],
  ['guide', 'Admin guide'],
];
const decode = (s) => s.replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&#34;', '"');

/** A signed-in staff account with these roles, and a tiny client that sends its cookie. */
async function signedIn(roles, displayName) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  return { id, roles, get: (url) => request.get(url).set('Cookie', cookie), cookie };
}

/** data-admin-area values of the sidebar's links, in page order. */
function sidebarKeys(html) {
  const nav = /<nav class="side-nav" aria-label="Admin">[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  return [...nav.matchAll(/data-admin-area="([a-z]+)"/g)].map((m) => m[1]);
}
/** data-locked-area values: the areas drawn locked (final polish R23), in page order. */
function lockedKeys(html) {
  const nav = /<nav class="side-nav" aria-label="Admin">[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  return [...nav.matchAll(/data-locked-area="([a-z]+)"/g)].map((m) => m[1]);
}
/** What the sidebar should hold for these roles, from the area modules and can(). */
// What each role should see, computed from nav.js and can(): items the role may open
// are links, the others are drawn locked (greyed, not focusable, R23).
const expectedKeys = (roles) => ADMIN_NAV.filter((i) => canOpen({ roles }, i)).map((i) => i.key);
const expectedLocked = (roles) => ADMIN_NAV.filter((i) => !canOpen({ roles }, i)).map((i) => i.key);

const people = {};
before(async () => {
  people.admin = await signedIn(['admin'], 'Ana Admin');
  people.editor = await signedIn(['editor'], 'Eddie Editor');
  people.viewer = await signedIn(['viewer'], 'Vic Viewer');
  people.field = await signedIn(['field'], 'Fiona Field');
  people.viewerField = await signedIn(['viewer', 'field'], 'Vera Both');
});

// nav.js on its own: the item list, which area owns a path, when tabs show, and the
// initials and role names in the person block.
describe('the navigation model (src/admin/nav.js)', () => {
  test('the eleven sidebar items are the brief’s, in its order, with a divider before Activity history', () => {
    assert.deepEqual(ADMIN_NAV.map((i) => [i.key, i.label]), SIDEBAR);
    assert.deepEqual(ADMIN_NAV.filter((i) => i.group === 'main').map((i) => i.key), ['dashboard', 'inquiries', 'projects', 'website', 'board', 'team']);
    for (const i of ADMIN_NAV) {
      assert.ok(i.href.startsWith('/admin'), i.key);
      assert.match(i.icon, /^i-[a-z]+$/, i.key);
      assert.equal(adminLinks[i.key].home(), i.href, `${i.key}: home() is the sidebar address`);
    }
    assert.deepEqual(
      ADMIN_NAV.filter((i) => i.badges.length).map((i) => [i.key, [...i.badges]]),
      // R28 (board-requests 2): the board has no Applications tab or badge any more.
      [['inquiries', ['inquiries']], ['projects', ['entries', 'stories']], ['team', ['help']]],
    );
  });

  test('a path belongs to the area with the longest matching address; /admin is the Dashboard only', () => {
    assert.equal(areaForPath('/admin').key, 'dashboard');
    assert.equal(areaForPath('/admin/').key, 'dashboard');
    assert.equal(areaForPath('/admin/board/problems/3').key, 'board');
    assert.equal(areaForPath('/admin/guide').key, 'guide');
    assert.equal(areaForPath(adminLinks.projects.entry(7)).key, 'projects');
    assert.equal(areaForPath('/admin/nope'), null);
  });

  test('tabs show only when two or more are visible, and the root tab owns unclaimed pages', () => {
    // R28: the board declares one tab (Open problems), so it has no tab row; Team's two
    // (People, Field app help) show the rule.
    const board = ADMIN_NAV.find((i) => i.key === 'board');
    assert.deepEqual(tabsFor({ roles: ['admin'] }, board, '/admin/board/applications/4'), [], 'one tab: no tab row');
    const team = ADMIN_NAV.find((i) => i.key === 'team');
    assert.deepEqual(tabsFor({ roles: ['admin'] }, team, '/admin/team/help').map((t) => [t.key, t.current]), [['people', false], ['help', true]]);
    assert.deepEqual(tabsFor({ roles: ['admin'] }, team, '/admin/team/7').map((t) => t.current), [true, false], 'the root tab owns unclaimed pages');
    assert.deepEqual(tabsFor({ roles: ['viewer'] }, team, '/admin/team'), [], 'nothing visible, no tab row');
  });

  test('initials and role names', () => {
    assert.equal(initials('Julian Miles'), 'JM');
    assert.equal(initials('julian@example.org'), 'J');
    assert.equal(initials('Ana'), 'A');
    assert.equal(roleLabel({ roles: ['viewer', 'editor'] }), 'Website editor');
    assert.equal(roleLabel({ roles: ['admin', 'field'] }), 'Admin');
    assert.equal(roleLabel({ roles: ['viewer'] }), 'View only');
    assert.equal(roleLabel({ roles: ['field'] }), 'Field staff');
  });
});

// Each role's front door: visitors go to sign-in, a Website editor lands on the Website
// and gets a helpful 403 elsewhere, and a field-only account is pointed back to its app
// with a bare shell (no admin links it cannot use).
describe('who can open the admin', () => {
  test('a visitor who is not signed in is sent to sign in', async () => {
    const res = await request.get('/admin').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin');
  });

  test('/admin is the Dashboard for admins and View only; a Website editor is sent to the Website (R23)', async () => {
    for (const who of ['admin', 'viewer']) {
      const res = await people[who].get('/admin').expect(200);
      assert.match(res.text, /<h1 class="page-header__title">Dashboard<\/h1>/, who);
      assert.match(res.text, /data-admin-area="dashboard" aria-current="page"/, who);
    }
    const editor = await people.editor.get('/admin').expect(303);
    assert.equal(editor.headers.location, '/admin/website');
    const website = await people.editor.get('/admin/website').expect(200);
    assert.match(website.text, /data-admin-area="website" aria-current="page"/);
  });

  test('the brand links to the person’s own start: the Dashboard, or a Website editor’s Website', async () => {
    const admin = await people.admin.get('/admin').expect(200);
    assert.match(admin.text, /<a class="side-brand" href="\/admin">/);
    assert.match(admin.text, /<a class="admin-bar__brand" href="\/admin">/);
    const editor = await people.editor.get('/admin/website').expect(200);
    assert.match(editor.text, /<a class="side-brand" href="\/admin\/website">/);
    assert.match(editor.text, /<a class="admin-bar__brand" href="\/admin\/website">/);
  });

  test('the admin is called RiseHQ: page title, sidebar and phone bar (Julian, 2026-12-04)', async () => {
    const admin = await people.admin.get('/admin').expect(200);
    assert.match(admin.text, /<title>Dashboard · RiseHQ<\/title>/);
    assert.match(admin.text, /<span class="side-brand__name">RiseHQ<\/span>/);
    assert.match(admin.text, /<span>RiseHQ<\/span><\/a>/);
    assert.doesNotMatch(admin.text, /SRCA admin|SRCA <span class="side-brand__sub">Admin/);
  });

  test('a Website editor gets 403 everywhere but the Website, their Settings and the guide, and the page says who can open it', async () => {
    for (const path of ['/admin/inquiries', '/admin/projects', '/admin/board/problems', '/admin/team', '/admin/activity', '/admin/data', '/admin/settings/organization']) {
      const res = await people.editor.get(path);
      assert.equal(res.status, 403, path);
      assert.match(res.text, /data-cms-key="errors\.forbidden\.title"/, path);
    }
    const res = await people.editor.get('/admin/inquiries').expect(403);
    const main = res.text.slice(res.text.indexOf('<main'));
    assert.match(main, /Admins and View only accounts can open this page\./);
    assert.match(main, /<a class="button" href="\/admin\/website">Go to Website<\/a>/);
    const team = await people.editor.get('/admin/team').expect(403);
    assert.match(team.text, /Admins can open this page\./);
    for (const path of ['/admin/website', '/admin/settings', '/admin/settings/notifications', '/admin/settings/display', '/admin/guide']) {
      await people.editor.get(path).expect(200);
    }
  });

  test('a field-only account cannot open the admin, and sees no admin menu', async () => {
    for (const path of ['/admin', '/admin/guide', '/admin/inquiries', '/admin/account']) {
      const res = await people.field.get(path);
      assert.ok(res.status === 403 || (res.status === 303 && res.headers.location.startsWith('/field')), `${path} → ${res.status}`);
      if (res.status === 403) assert.deepEqual(sidebarKeys(res.text), [], `${path} shows admin areas`);
    }
    // Every 403 under /admin (even the role guard's own) gets the shell, so the account
    // is pointed at its app instead of at more 403s.
    const res = await people.field.get('/admin').expect(403);
    assert.match(res.text, /This account is for Rise OnTheGo/);
    assert.match(res.text, /href="\/field\/"/);
    assert.doesNotMatch(res.text, /href="\/admin\/(guide|account|settings)/, 'no links to admin pages it cannot open');
    assert.doesNotMatch(res.text, /class="admin-bar"/, 'no Menu button with nothing in it');
    // With no Menu, the sidebar must not be a drawer on phones (admin.css draws a "bare"
    // shell's sidebar above the page), or the field app link and Sign out are unreachable.
    assert.match(res.text, /<div class="admin-shell admin-shell--bare" data-admin-shell>/);
    const admin = await people.admin.get('/admin').expect(200);
    assert.match(admin.text, /<div class="admin-shell" data-admin-shell>/);
  });

  test('area files that sort first still get the sidebar', async () => {
    const res = await people.editor.get('/admin/settings').expect(200);
    assert.deepEqual(sidebarKeys(res.text), expectedKeys(['editor']));
    assert.deepEqual(lockedKeys(res.text), expectedLocked(['editor']));
  });
});

// The sidebar per role, in the brief's order, with locked items announced to screen
// readers as "not available with your role", the current area marked aria-current, and
// Sign out as a POST carrying the CSRF token (never a GET link a page could trigger).
describe('the sidebar shows only what the roles allow (brief §2.1, §4)', () => {
  test('each role’s items, in the brief’s order, split by the divider; the rest locked (R23)', async () => {
    for (const who of ['admin', 'editor', 'viewer', 'viewerField']) {
      const p = people[who];
      const res = await p.get('/admin/settings').expect(200);
      const keys = sidebarKeys(res.text);
      assert.deepEqual(keys, expectedKeys(p.roles), who);
      assert.deepEqual(lockedKeys(res.text), expectedLocked(p.roles), `${who}: locked`);
      // Locked items: not a link, not focusable, a lock icon, and words for screen readers.
      for (const key of lockedKeys(res.text)) {
        const item = ADMIN_NAV.find((i) => i.key === key);
        assert.match(
          decode(res.text),
          new RegExp(`<li><span class="side-link side-link--locked" data-locked-area="${key}"><svg class="side-link__icon" aria-hidden="true" focusable="false"><use href="#${item.icon}"></use></svg><span class="side-link__label">${item.label}<span class="visually-hidden">, not available with your role</span></span><svg class="side-link__lock" aria-hidden="true" focusable="false"><use href="#i-lock"></use></svg></span></li>`),
          `${who} ${key} locked`,
        );
      }
      assert.deepEqual(keys, SIDEBAR.map(([k]) => k).filter((k) => keys.includes(k)), `${who}: brief order`);
      const lists = res.text.match(/<ul class="side-list side-list--(main|more)">/g) ?? [];
      assert.deepEqual(lists, ['<ul class="side-list side-list--main">', '<ul class="side-list side-list--more">'], who);
      for (const [key, label] of SIDEBAR.filter(([k]) => keys.includes(k))) {
        const item = ADMIN_NAV.find((i) => i.key === key);
        assert.match(decode(res.text), new RegExp(`<a class="side-link" href="${item.href.replace(/[?]/g, '\\?')}" data-admin-area="${key}"[^>]*><svg class="side-link__icon"[^>]*><use href="#${item.icon}"></use></svg><span class="side-link__label">${label}</span>`), `${who} ${key}`);
      }
    }
    // The §4 split, spelled out once so a capability mistake shows here.
    assert.deepEqual(expectedKeys(['admin']), SIDEBAR.map(([k]) => k));
    assert.ok(!expectedKeys(['viewer']).includes('team') && !expectedKeys(['viewer']).includes('board'));
    assert.ok(expectedKeys(['viewer']).includes('spending') && !expectedKeys(['editor']).includes('spending'));
    // A Website editor: the Website, their Settings and the Admin guide (D4).
    assert.deepEqual(expectedKeys(['editor']), ['website', 'settings', 'guide']);
    assert.deepEqual(expectedLocked(['admin']), []);
  });

  test('locked items carry no badge, and the admin’s badges stay', async () => {
    const editor = await signedIn(['editor'], 'Eda Editor');
    const res = await editor.get('/admin/website').expect(200);
    const nav = /<nav class="side-nav" aria-label="Admin">[\s\S]*?<\/nav>/.exec(res.text)?.[0] ?? '';
    assert.doesNotMatch(nav, /side-badge/);
    assert.doesNotMatch(res.text, /admin-bar__dot/);
  });

  test('the current area is marked on its own pages and deeper ones', async () => {
    const cases = [
      ['/admin', 'dashboard'],
      ['/admin/board/problems', 'board'],
      ['/admin/guide', 'guide'],
      [adminLinks.settings.home(), 'settings'],
      ['/admin/activity', 'activity'],
    ];
    for (const [path, key] of cases) {
      const res = await people.admin.get(path).expect(200);
      const current = [...res.text.matchAll(/data-admin-area="([a-z]+)" aria-current="page"/g)].map((m) => m[1]);
      assert.deepEqual(current, [key], path);
    }
  });

  test('the signed-in person, their role, the website and field app links, and Sign out (a POST with the token)', async () => {
    const res = await people.admin.get('/admin').expect(200);
    const token = /<meta name="csrf-token" content="([^"]+)">/.exec(res.text)?.[1];
    assert.ok(token);
    assert.match(res.text, new RegExp(`<a class="side-me__who" href="${adminLinks.settings.account()}"><span class="avatar" aria-hidden="true">AA</span><span class="side-me__text"><span class="side-me__name">Ana Admin</span><span class="side-me__role">Admin</span></span>`));
    assert.match(res.text, /<a class="side-me__link" href="\/"><svg class="side-link__icon" aria-hidden="true" focusable="false"><use href="#i-website"><\/use><\/svg><span>View the website<\/span><\/a>/);
    assert.match(res.text, /<a class="side-me__link" href="\/field\/"><svg class="side-link__icon" aria-hidden="true" focusable="false"><use href="#i-phone"><\/use><\/svg><span>Open Rise OnTheGo<\/span><\/a>/, 'admins hold field.use');
    assert.match(res.text, new RegExp(`<form class="side-me__signout" method="post" action="/logout">\\s*<input type="hidden" name="_csrf" value="${token}">\\s*<button type="submit" class="side-me__button">Sign out</button>`));
    // R26 (Julian: "put view website and open field app above the profile/sign out"):
    // the links come first, then the person, then Sign out.
    const me = res.text.slice(res.text.indexOf('<div class="side-me">'));
    const at = (needle) => me.indexOf(needle);
    assert.ok(at('View the website') > 0 && at('View the website') < at('Open Rise OnTheGo'), 'website, then field app');
    assert.ok(at('Open Rise OnTheGo') < at('class="side-me__who"'), 'links above the person');
    assert.ok(at('class="side-me__who"') < at('Sign out'), 'the person, then Sign out');
    const editor = await people.editor.get('/admin/website').expect(200);
    assert.match(editor.text, /<span class="side-me__role">Website editor<\/span>/);
    assert.doesNotMatch(editor.text, /Open Rise OnTheGo/);
    const viewer = await people.viewer.get('/admin').expect(200);
    assert.match(viewer.text, /<span class="side-me__role">View only<\/span>/);
    const both = await people.viewerField.get('/admin').expect(200);
    assert.match(both.text, /href="\/field\/"><svg[^>]*><use href="#i-phone"><\/use><\/svg><span>Open Rise OnTheGo/);
  });

  test('tablets and phones get a Menu button that opens the sidebar (works without JavaScript too)', async () => {
    const res = await people.admin.get('/admin').expect(200);
    assert.match(res.text, /<a class="admin-bar__menu" href="#admin-sidebar" role="button" aria-controls="admin-sidebar" aria-expanded="false" data-sidebar-open>/);
    assert.match(res.text, /<div class="admin-sidebar" id="admin-sidebar" data-admin-sidebar>/);
    assert.match(res.text, /<a class="side-close" href="#main" data-sidebar-close>/);
    assert.match(res.text, /<div class="admin-scrim" data-sidebar-scrim hidden><\/div>/);
  });
});

// The shared page-header partial is rendered directly with EJS here so its options can
// be tested one by one: tabs with counts, back link, actions (only data- and aria-
// attributes pass, so no inline handler can slip in) and a lede whose parts are escaped.
describe('the page header', () => {
  test('"Help with this screen" opens the area’s guide topic; the guide itself has none', async () => {
    const dash = await people.admin.get('/admin').expect(200);
    assert.match(dash.text, /<a class="page-header__help" href="\/admin\/guide#dashboard">/);
    const guide = await people.admin.get('/admin/guide').expect(200);
    assert.doesNotMatch(guide.text, /class="page-header__help"/);
    // A screen not converted to the page header yet still gets its topic from the layout.
    for (const key of ['board', 'activity', 'team']) {
      const item = ADMIN_NAV.find((i) => i.key === key);
      const res = await people.admin.get(item.href).expect(200);
      assert.match(res.text, new RegExp(`href="/admin/guide#${item.guide}"[^>]*>(<svg[^>]*><use href="#i-help"></use></svg>)?Help with this screen</a>`), key);
    }
  });

  test('tabs: the area’s tabs, the current one marked, counts only when above zero', async () => {
    const app = express();
    app.set('views', `${ROOT_DIR}/src/views`);
    app.set('view engine', 'ejs');
    const ejs = (await import('ejs')).default;
    const { adminShellFor, applyBadges } = await import('../../src/admin/nav.js');
    // R28 (board-requests 2): Team's tabs carry the count now that the board has one tab.
    const render = (locals) => ejs.renderFile(`${ROOT_DIR}/src/views/partials/admin/page-header.ejs`, { csrfToken: 't', currentPath: '/admin/team/help', ...locals });
    const shell = applyBadges(adminShellFor({ roles: ['admin'] }, '/admin/team/help'), { applications: 0, inquiries: 0, entries: 0, stories: 0, help: 2 });
    const html = await render({ title: 'Team', adminShell: shell });
    assert.match(html, /<nav class="tabs" aria-label="Team" data-admin-tabs>/);
    assert.match(html, /<a class="tabs__tab" href="\/admin\/team\/help" aria-current="page">Field app help<span class="tabs__count" aria-hidden="true">2<\/span><span class="visually-hidden">, 2 unanswered<\/span><\/a>/);
    assert.match(html, /<a class="tabs__tab" href="\/admin\/team">People<\/a>/);
    const none = await render({ title: 'Team', adminShell: shell, tabs: false });
    assert.doesNotMatch(none, /data-admin-tabs/);
    const actions = await render({
      title: 'Projects',
      adminShell: shell,
      tabs: false,
      back: { href: '/admin/projects', label: 'All projects' },
      actions: [{ label: 'New project', href: '/admin/projects/new', kind: 'primary', icon: 'plus', attrs: { 'data-x': '1', onclick: 'bad()' } }],
    });
    assert.match(actions, /<a class="page-header__back" href="\/admin\/projects">/);
    assert.match(actions, /<a class="button button--primary" href="\/admin\/projects\/new" data-x="1"><svg class="button__icon"/);
    assert.doesNotMatch(actions, /onclick/, 'only data- and aria- attributes');

    // A lede made of parts: text, a link and badges, every part escaped.
    const parts = await render({
      title: 'Team <b>',
      adminShell: shell,
      tabs: false,
      titleId: 'confirm-heading',
      lede: ['Applied for ', { href: '/admin/board/problems/1', label: 'A <problem>' }, ' ', { badge: 'Approved', tone: 'badge--ok', attrs: { 'data-application-status': 'approved', onclick: 'x' } }],
    });
    assert.match(parts, /<h1 class="page-header__title" id="confirm-heading">Team &lt;b&gt;<\/h1>/);
    assert.match(parts, /<p class="page-header__lede">Applied for <a href="\/admin\/board\/problems\/1">A &lt;problem&gt;<\/a> <span class="badge badge--ok" data-application-status="approved">Approved<\/span><\/p>/);
    assert.doesNotMatch(parts, /onclick/);
  });

  // F-10, LC-5, LC-7, A-10: every header in these areas is the shared partial, its back
  // link the chevron .page-header__back; no typed arrows and no unstyled .back-link.
  test('the admin areas draw their headers and back links one way', () => {
    const dirs = ['inquiries', 'dashboard', 'board', 'team', 'activity', 'data', 'settings'].map((d) => `${ROOT_DIR}/src/views/admin/${d}`);
    const files = [`${ROOT_DIR}/src/views/admin/_header.ejs`];
    for (const dir of dirs) for (const f of readdirSync(dir)) if (f.endsWith('.ejs')) files.push(`${dir}/${f}`);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const name = file.slice(ROOT_DIR.length);
      assert.doesNotMatch(text, /class="page-header"/, `${name}: a hand-written page header`);
      assert.doesNotMatch(text, /class="back-link"/, `${name}: .back-link has no CSS`);
      assert.doesNotMatch(text, />\s*← /, `${name}: a typed back arrow`);
      assert.doesNotMatch(text, /inq-pill/, `${name}: the old yellow New pill`);
    }
  });
});

// A crawl from /admin checks rules every screen must keep: the CSRF meta tag, the skip
// link first, one h1, private no-store caching, and the strict CSP rule (no inline
// script, style attribute or event handler).
describe('the shell on every screen', () => {
  /** Admin screens reachable by links from /admin (one per address pattern, at most 40). */
  async function crawl(person, limit = 40) {
    const queue = ['/admin'];
    const seen = new Set();
    const pages = [];
    const patternOf = (p) => p.replace(/\?.*$/, '').replace(/\/\d+(?=\/|$)/g, '/:id');
    while (queue.length && pages.length < limit) {
      const p = queue.shift();
      if (seen.has(patternOf(p))) continue;
      seen.add(patternOf(p));
      const res = await person.get(p);
      if (res.status !== 200 || !/text\/html/.test(res.headers['content-type'] ?? '')) continue;
      // The map editor draws its own full-screen page (no admin layout) until the
      // Website area replaces it.
      if (!res.text.includes('data-admin-shell')) continue;
      pages.push({ path: p, text: res.text, headers: res.headers });
      for (const m of res.text.matchAll(/href="(\/admin[^"#]*)/g)) {
        const href = decode(m[1]);
        if (/export|\.csv|logout|download/.test(href)) continue;
        if (!seen.has(patternOf(href))) queue.push(href);
      }
    }
    return pages;
  }

  test('CSRF meta, skip link first, the shell’s styles and script, no inline script, style or handlers', async () => {
    const pages = await crawl(people.admin);
    assert.ok(pages.length >= 15, `crawled ${pages.length} admin screens`);
    for (const { path, text, headers } of pages) {
      assert.match(text, /<meta name="csrf-token" content="[^"]+">/, path);
      assert.match(text, /<body class="admin">\s*<a class="skip-link" href="#main">Skip to main content<\/a>/, `${path}: skip link first`);
      assert.match(text, /<main id="main" class="admin-main" tabindex="-1">/, path);
      assert.equal(headers['cache-control'], 'private, no-store', path);
      assert.doesNotMatch(text, /\sstyle="/, `${path}: style attribute`);
      assert.doesNotMatch(text, /\son[a-z]+="/, `${path}: inline handler`);
      for (const tag of text.match(/<script\b[^>]*>/g) ?? []) {
        assert.ok(/\ssrc="/.test(tag) || /type="application\/json"/.test(tag), `${path}: inline script ${tag}`);
      }
      assert.equal((text.match(/<h1\b/g) ?? []).length, 1, `${path}: one h1`);
      assert.doesNotMatch(text, /admin-topbar|context-nav|user-menu/, `${path}: the old top bar is gone`);
    }
  });

  test('the shell script, the area stylesheets and the confirm dialog are wired in', async () => {
    const res = await people.admin.get('/admin').expect(200);
    const js = /<script type="module" src="(\/js\/admin\/shell\.js\?v=[0-9a-f]+)"><\/script>/.exec(res.text)?.[1];
    assert.ok(js);
    await request.get(js).expect(200).expect('Content-Type', /javascript/);
    const sheets = [...res.text.matchAll(/<link rel="stylesheet" href="(\/css\/[^"?]+)\?v=[0-9a-f]+">/g)].map((m) => m[1]);
    // admin-website.css held only a comment and was removed (LC-17).
    assert.deepEqual(sheets.slice(0, 5), ['/css/admin.css', '/css/admin-inquiries.css', '/css/admin-projects.css', '/css/admin-team.css', '/css/admin-data.css']);
    assert.ok(!sheets.includes('/css/admin-website.css'));
    for (const s of sheets) await request.get(s).expect(200).expect('Content-Type', /css/);
    assert.match(res.text, /<dialog class="confirm-dialog" id="admin-confirm"/);
    assert.match(res.text, /role="status" aria-live="polite" data-toast-region="polite"/);
    assert.match(res.text, /<svg class="icon-sprite"[^>]*>[\s\S]*<symbol id="i-dashboard"/);
    assert.match(res.text, /<html lang="en" data-text-size="normal">/);
  });

  test('a flash message from the last form appears once, in the status line', async () => {
    const user = await signedIn(['editor']);
    const row = await db('session').whereRaw("(sess->>'userId')::bigint = ?", [user.id]).first();
    const sess = typeof row.sess === 'string' ? JSON.parse(row.sess) : row.sess;
    sess.flash = { type: 'success', message: 'Your changes are saved.' };
    await db('session').where('sid', row.sid).update({ sess: JSON.stringify(sess) });
    const first = await user.get('/admin/website').expect(200);
    assert.match(first.text, /<main[\s\S]*class="admin-status"[\s\S]*data-toast data-flash>\s*<p class="toast__text">Your changes are saved\.<\/p>/);
    const second = await user.get('/admin/website').expect(200);
    assert.doesNotMatch(second.text, /Your changes are saved/);
  });

  test('an unknown admin address shows the not-found page inside the admin shell', async () => {
    const res = await people.admin.get('/admin/no-such-screen').expect(404);
    assert.deepEqual(sidebarKeys(res.text), expectedKeys(['admin']));
    assert.doesNotMatch(res.text, /aria-current="page"/, 'no area is current');
    assert.doesNotMatch(res.text, /class="side-badge"/, 'no badges on error pages');
    // F-12: the way out goes to the Dashboard, not the public Home.
    const main = res.text.slice(res.text.indexOf('<main'));
    assert.match(main, /<a class="button" href="\/admin">Go to the Dashboard<\/a>/);
    assert.doesNotMatch(main, /Go to the home page/);
    // The public site's not-found page keeps its CMS link to Home.
    const pub = await request.get('/no-such-page').expect(404);
    assert.match(pub.text, /Go to the home page/);
  });
});

// docs/ADMIN_GUIDE.md is rendered inside the admin. Every area's "Help with this
// screen" link must land on a heading that exists, and the small Markdown renderer must
// escape HTML and refuse javascript: and protocol-relative links.
describe('Admin guide (brief §2.12; MASTER_PLAN §3.22)', () => {
  const guideMd = readFileSync(`${ROOT_DIR}/docs/ADMIN_GUIDE.md`, 'utf8');
  const { headings } = renderMarkdown(guideMd);
  const ids = new Set(headings.map((h) => h.id));

  test('one section per sidebar area, and every topic the screens link to', () => {
    const level = new Map(headings.map((h) => [h.id, h.level]));
    for (const id of ['dashboard', 'inquiries', 'projects', 'website', 'university-board', 'team', 'activity-history', 'data-charts-and-downloads', 'spending-and-traffic', 'settings', 'how-field-staff-use-the-field-app']) {
      assert.equal(level.get(id), 2, `## #${id}`);
    }
    for (const id of [
      'answering-an-inquiry',
      'exporting-the-crm',
      'adding-a-project',
      'approving-a-field-entry',
      'setting-up-a-check-in-plan',
      'stories-and-business-profiles',
      'tags-and-indicators',
      'recording-a-consent-withdrawal',
      'publishing-an-update',
      'running-the-university-board',
      'adding-a-team-member',
      'signing-out-a-lost-phone',
      'answering-field-app-help',
      'using-the-data-screen',
      'your-account',
    ]) {
      assert.ok(ids.has(id), `missing heading #${id}`);
    }
  });

  test('every area’s help link goes to a heading that exists', () => {
    for (const i of ADMIN_NAV) if (i.guide) assert.ok(ids.has(i.guide), `${i.label} → #${i.guide}`);
  });

  test('renders inside the admin for every admin-site role, with a list of topics', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const res = await people[who].get('/admin/guide').expect(200);
      assert.match(res.text, /<h1 class="page-header__title">Admin guide<\/h1>/);
      assert.match(res.text, /<li><a href="#dashboard">Dashboard<\/a><\/li>/);
      assert.match(res.text, /<h3 id="signing-out-a-lost-phone">Signing out a lost phone<\/h3>/);
      assert.equal((res.text.match(/<h1\b/g) ?? []).length, 1, 'exactly one h1');
    }
  });

  test('the renderer escapes HTML and refuses unsafe links', () => {
    const { html } = renderMarkdown(
      [
        '## Hello <script>alert(1)</script>',
        '',
        'Text with **bold**, a [safe link](/admin/crm?a=1&b=2), an [outside link](https://example.org)',
        'and a [bad link](javascript:alert(1)) or [another](//evil.example) <img src=x onerror=alert(1)>.',
        '',
        '- one',
        '- two **strong**',
        '1. first',
        '2. second',
      ].join('\n'),
    );
    assert.match(html, /<h2 id="hello-script-alert-1-script">Hello &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h2>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<a href="\/admin\/crm\?a=1&amp;b=2">safe link<\/a>/);
    assert.match(html, /<a href="https:\/\/example\.org" rel="noopener">outside link<\/a>/);
    assert.doesNotMatch(html, /javascript:alert\(1\)"/);
    assert.doesNotMatch(html, /href="\/\/evil/);
    assert.match(html, /bad link/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, /<ul><li>one<\/li><li>two <strong>strong<\/strong><\/li><\/ul>/);
    assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
    assert.doesNotMatch(html, /<script|<img/);
  });
});
