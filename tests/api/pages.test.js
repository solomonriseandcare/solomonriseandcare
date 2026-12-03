// Public pages and their shared chrome (§6.1–6.3): every route renders with the top bar
// and footer, addresses that name a record are checked against the database, and no
// rendered page carries anything the §15 content security policy would block.
//
// The route list below is written out by hand from §6.3 rather than imported from
// src/routes/public.js, so a page dropped from the router fails here.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() publishes one example project and one business profile so the
// two record pages have something real to render. Pages are fetched as an anonymous
// visitor and parsed with node-html-parser; the layout tests render the EJS layout
// directly with stand-in CMS helpers for cases no route reaches yet. The staff-link
// tests use signedInCookie() sessions.
// Why it matters: every public page must work with the strict CSP (no inline style or
// script, or the browser silently drops it), carry the same skip link, top bar and
// footer for keyboard and screen-reader users (WCAG 2.2 AA), and show only CMS words or
// record data, so SRCA can change every word without a developer.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import ejs from 'ejs';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { ROOT_DIR } = await import('../../src/config.js');
const { MISSING_PAGE_KEYS } = await import('../../src/routes/public.js');
const { helpersFor, renderAttrs, escapeHtml } = await import('../../src/services/cms.js');
const { SITE_NAV } = await import('../../src/content/siteNav.js');

// §6.3, minus /login, /invite/:token and /mfa (the auth engineer's routes).
const STATIC_ROUTES = [
  '/',
  '/about',
  '/about/impact',
  '/about/accountability',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/universities',
  '/privacy',
  '/accessibility',
];

// One published example project with a published business profile, so the two
// record pages have something real to find.
const record = {};
before(async () => {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').where({ key: 'jobs' }).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const [project] = await db('projects')
    .insert({
      slug: 'pages-test-bakery',
      name: 'Pages test bakery',
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Test area',
      start_date: '2026-01-05',
      is_published: true,
      is_example: true,
    })
    .returning(['id', 'slug']);
  const [business] = await db('business_profiles')
    .insert({ project_id: project.id, slug: 'pages-test-bakery-co', started_on: '2026-01-05', is_published: true, is_example: true })
    .returning(['id', 'slug']);
  await db('projects').insert({
    slug: 'pages-test-unpublished',
    name: 'Unpublished project',
    project_type_id: type.id,
    focus_area_id: focus.id,
    province_id: province.id,
    area_label: 'Test area',
    start_date: '2026-01-05',
    is_published: false,
  });
  Object.assign(record, { project, business });
});

// Parse a response's HTML (comments dropped).
const html = (res) => parse(res.text, { comment: false });

/** Every rendered public page has the skip link, top bar, main and footer. */
function assertChrome(res, path) {
  const doc = html(res);
  assert.ok(doc.querySelector('a.skip-link[href="#main"]'), `${path}: skip link`);
  assert.ok(doc.querySelector('header.site-top nav#site-nav'), `${path}: top bar`);
  assert.ok(doc.querySelector('main#main'), `${path}: main`);
  assert.ok(doc.querySelector('footer.site-footer'), `${path}: footer`);
  assert.ok(doc.querySelector('main h1'), `${path}: page heading`);
  return doc;
}

/** Problems the CSP would cause: style attributes, inline script, inline handlers. */
function cspProblems(doc) {
  const problems = [];
  for (const el of doc.querySelectorAll('*')) {
    for (const name of Object.keys(el.attributes)) {
      if (name.toLowerCase() === 'style') problems.push(`style= on <${el.rawTagName}>`);
      if (/^on/i.test(name)) problems.push(`${name}= on <${el.rawTagName}>`);
    }
    if (el.rawTagName?.toLowerCase() === 'script') {
      const type = el.getAttribute('type');
      const inert = type === 'application/json';
      if (!inert && (!el.getAttribute('src') || el.text.trim() !== '')) problems.push('inline <script>');
    }
    if (el.rawTagName?.toLowerCase() === 'style') problems.push('<style> element');
  }
  return problems;
}

/** Visible text outside any element marked as CMS content or dynamic data (§8.1). */
function unmarkedText(doc) {
  const found = [];
  const walk = (node, marked) => {
    if (node.nodeType === 3) {
      if (!marked && node.text.trim()) found.push(node.text.trim());
      return;
    }
    const tag = node.rawTagName?.toLowerCase();
    if (tag === 'head' || tag === 'script' || tag === 'template') return;
    const here = marked || (node.attributes && ('data-cms-key' in node.attributes || 'data-cms-source' in node.attributes));
    for (const child of node.childNodes) walk(child, here);
  };
  walk(doc, false);
  return found;
}

// Every route of §6.3 answers 200 with the chrome, its own heading and tab title.
describe('every public page renders (§6.3)', () => {
  test('each route answers 200 with the top bar, a heading and the footer', async () => {
    for (const path of STATIC_ROUTES) {
      const res = await request.get(path);
      assert.equal(res.status, 200, `${path} → ${res.status}`);
      assert.match(res.headers['content-type'], /text\/html/);
      // A page with a form carries a per-visitor CSRF token, so it is never stored
      // (hardening sweep ACC-4); every other page is revalidated (§16).
      const hasForm = /name="_csrf"/.test(res.text);
      assert.equal(res.headers['cache-control'], hasForm ? 'private, no-store' : 'no-cache', `${path}: HTML cache policy`);
      const doc = assertChrome(res, path);
      // Every visible word is editable or comes from data (§8.1); the full
      // content-coverage test arrives with the finished pages in phase 4.
      assert.deepEqual(unmarkedText(doc.querySelector('body')), [], `${path}: text outside the CMS`);
    }
  });

  test('a published project and business render their own page', async () => {
    const p = await request.get(`/projects/${record.project.slug}`).expect(200);
    const pd = assertChrome(p, 'project');
    assert.equal(pd.querySelector('main h1').getAttribute('data-cms-source'), `project:${record.project.id}`);
    assert.equal(pd.querySelector('main h1').text, 'Pages test bakery');
    assert.ok(pd.querySelector('main [data-cms-key="global.example_badge"]'), 'example project shows the Example badge (§2.3)');

    const b = await request.get(`/our-businesses/${record.business.slug}`).expect(200);
    const bd = assertChrome(b, 'business');
    assert.equal(bd.querySelector('main h1').getAttribute('data-cms-source'), `business:${record.business.id}`);
  });

  test('the browser tab title ends with the site name', async () => {
    const doc = html(await request.get('/about').expect(200));
    assert.match(doc.querySelector('title').text, /Solomon Rise & Care Association$/);
  });

  test('each page uses its own heading and tab title, not the menu-label fallback', async () => {
    // The router falls back to a menu label so a page never breaks when its module is
    // missing or renamed; this is where that shows up.
    assert.deepEqual(MISSING_PAGE_KEYS, [], 'page CMS keys the router looks for but no module declares');
    for (const path of STATIC_ROUTES.filter((p) => p !== '/')) {
      const doc = html(await request.get(path).expect(200));
      const key = doc.querySelector('main h1').getAttribute('data-cms-key') ?? '';
      assert.match(key, /\.hero\.title$/, `${path}: heading is ${key}`);
      assert.ok(doc.querySelector('meta[name="description"]')?.getAttribute('content'), `${path}: meta description`);
    }
    // Home's headline is the two tour words (§7.13).
    const home = html(await request.get('/').expect(200));
    assert.deepEqual(
      home.querySelectorAll('main h1 [data-cms-key]').map((el) => el.getAttribute('data-cms-key')),
      ['home.hero.title_word_1', 'home.hero.title_word_2'],
    );
  });
});

// Addresses that name a record (a pillar, project or business) are looked up: unknown,
// unpublished, malformed or hidden example records get the editable 404 page, never a
// 500 or a page for a draft.
describe('addresses that name a record are checked (§6.3)', () => {
  test('an unknown pillar is the editable 404 page, with the usual chrome', async () => {
    for (const path of ['/our-work/nope', '/our-work/Education', '/our-work/education-', `/our-work/${'a'.repeat(81)}`]) {
      const res = await request.get(path).expect(404);
      const doc = assertChrome(res, path);
      assert.ok(doc.querySelector('[data-cms-key="errors.not_found.title"]'), `${path}: CMS 404 text`);
    }
  });

  test('unknown, unpublished or malformed project and business addresses are 404', async () => {
    for (const path of [
      '/projects/no-such-project',
      '/projects/pages-test-unpublished',
      '/projects/Bad_Slug',
      '/our-businesses/no-such-business',
      `/our-businesses/${record.project.slug}`, // a project slug is not a business slug
    ]) {
      await request.get(path).expect(404);
    }
  });

  test('example records disappear when example data is switched off (§2.3)', async () => {
    await db('settings')
      .insert({ key: 'show_example_data', value: JSON.stringify(false) })
      .onConflict('key')
      .merge();
    try {
      await request.get(`/projects/${record.project.slug}`).expect(404);
      await request.get(`/our-businesses/${record.business.slug}`).expect(404);
    } finally {
      await db('settings').where({ key: 'show_example_data' }).del();
    }
    await request.get(`/projects/${record.project.slug}`).expect(200);
  });
});

// The CSP check on every page: anything inline would be blocked in the browser and the
// page would break silently, so it is caught here instead.
describe('nothing the content security policy would block (§15)', () => {
  test('no style attributes, inline scripts or inline handlers on any page', async () => {
    const paths = [...STATIC_ROUTES, `/projects/${record.project.slug}`, `/our-businesses/${record.business.slug}`, '/our-work/nope'];
    for (const path of paths) {
      const res = await request.get(path);
      assert.deepEqual(cspProblems(html(res)), [], path);
    }
  });

  test('the stylesheet and menu script it links to are served', async () => {
    const doc = html(await request.get('/').expect(200));
    const css = doc.querySelector('link[rel="stylesheet"]').getAttribute('href');
    const js = doc.querySelector('script[type="module"]').getAttribute('src');
    assert.match(css, /^\/css\/site\.css\?v=[0-9a-f]{10}$/);
    assert.match(js, /^\/js\/site\/nav\.js\?v=[0-9a-f]{10}$/);
    const cssRes = await request.get(css).expect(200);
    assert.equal(cssRes.headers['cache-control'], 'public, max-age=31536000, immutable');
    await request.get(js).expect(200).expect('Content-Type', /javascript/);
    // Every file the stylesheet names (the fonts, the sign-in logo) exists and is
    // self-hosted (§3).
    for (const [, url] of cssRes.text.matchAll(/url\('([^']+)'\)/g)) {
      assert.match(url, /^\/(fonts|brand)\//, `${url} is self-hosted`);
      await request.get(url).expect(200);
    }
  });
});

// The top bar's menus: structure and ARIA wiring for keyboard and screen-reader users,
// labels from the CMS, and the staff link that depends on who is signed in (R37).
describe('top bar (§6.1)', () => {
  test('menus have the required structure and wiring', async () => {
    const doc = html(await request.get('/about/impact').expect(200));
    const nav = doc.querySelector('#site-nav');
    const hrefs = nav.querySelectorAll('a[href]').map((a) => a.getAttribute('href'));
    assert.deepEqual(
      hrefs.filter((h) => h !== '#'),
      [
        // No Home item (the logo links home); About's menu starts with About itself.
        '/about',
        '/about',
        '/about/impact',
        // Reports and documents is a section of Accountability, not a menu item (DECISIONS §152).
        '/about/accountability',
        '/contact',
        // Get involved's menu starts with Get involved itself; Donate left the menu.
        '/get-involved',
        '/get-involved',
        '/get-involved/universities',
        // Staff sign in moved to the footer (final polish R37).
      ],
    );
    // Parent labels are links with a separate chevron button that controls a menu.
    const toggles = nav.querySelectorAll('button[data-nav-toggle]');
    assert.deepEqual(
      toggles.map((b) => b.getAttribute('aria-controls')),
      ['site-menu-about', 'site-menu-get-involved'],
    );
    for (const b of toggles) {
      assert.equal(b.getAttribute('aria-expanded'), 'false');
      assert.ok(doc.querySelector(`#${b.getAttribute('aria-controls')}`), 'controlled menu exists');
      assert.ok(b.querySelector('[data-cms-key="global.nav.submenu_toggle"]').text.trim(), 'button has a name');
    }
    // Donate left the menu as redundant with Get involved (user request, 2026-12-01).
    assert.equal(doc.querySelector('#site-menu-donate'), null);
    assert.equal(doc.querySelector('#site-nav a[href="/get-involved/donate"]'), null);
    // The current page is marked for screen readers.
    assert.equal(nav.querySelector('a[aria-current="page"]').getAttribute('href'), '/about/impact');
    // Phone "Menu": a no-JavaScript link plus the button nav.js reveals.
    assert.ok(doc.querySelector('a[data-nav-open-link][href="#site-nav"]'));
    const open = doc.querySelector('button[data-nav-open]');
    assert.equal(open.getAttribute('aria-controls'), 'site-nav');
    assert.ok(open.hasAttribute('hidden'));
  });

  test('every label comes from the CMS; the top bar has no sign-in link (R37)', async () => {
    const doc = html(await request.get('/').expect(200));
    assert.deepEqual(unmarkedText(doc.querySelector('header.site-top')), []);
    // Sign in moved to the footer (final polish R37).
    assert.equal(doc.querySelector('header.site-top a[href="/login"]'), null);
    assert.equal(doc.querySelector('header.site-top a[href="/admin"]'), null);
    const footerLast = doc.querySelectorAll('footer .site-footer__links > li > a').at(-1);
    assert.equal(footerLast.getAttribute('href'), '/login');
    assert.equal(footerLast.getAttribute('data-cms-key'), 'global.nav.login');
    assert.equal(footerLast.text.trim(), 'Staff sign in');
  });

  // Signed-in views use a ready-made session row, which goes through the real session
  // store and loadUser exactly as a browser cookie would (same approach as the admin
  // shell tests; sign-in itself is the auth tests' job).
  const signedInAs = async (roles) => (await signedInCookie(roles)).cookie;

  test('the footer\'s staff link: "Admin" for admin, editor and viewer; field-only accounts get their app (R37)', async () => {
    const cases = [
      [['admin'], '/admin', 'global.nav.admin'],
      [['editor'], '/admin', 'global.nav.admin'],
      [['viewer', 'field'], '/admin', 'global.nav.admin'],
      [['field'], '/field/', 'global.nav.field_app'],
    ];
    for (const [roles, href, key] of cases) {
      const cookie = await signedInAs(roles);
      const res = await request.get('/about').set('Cookie', cookie).expect(200);
      const doc = html(res);
      const last = doc.querySelectorAll('footer .site-footer__links > li > a').at(-1);
      assert.equal(last.getAttribute('href'), href, `${roles}: account link`);
      assert.equal(last.getAttribute('data-cms-key'), key);
      assert.equal(doc.querySelectorAll('a[data-account-link]').length, 1, 'one account link');
      assert.equal(doc.querySelector('a[href="/login"]'), null);
      assert.equal(doc.querySelector('header.site-top a[data-account-link]'), null);
      assert.equal(res.headers['cache-control'], 'private, no-store', 'signed-in pages are not cached');
    }
  });

  test('accountLink follows ADMIN_SITE_ROLES (one list, R37)', async () => {
    const { accountLink } = await import('../../src/services/cms.js');
    const { ADMIN_SITE_ROLES } = await import('../../src/middleware/roles.js');
    for (const role of ADMIN_SITE_ROLES) assert.deepEqual(accountLink({ roles: [role] }), { key: 'admin', href: '/admin' });
    assert.deepEqual(accountLink({ roles: ['field'] }), { key: 'field_app', href: '/field/' });
    assert.deepEqual(accountLink(null), { key: 'login', href: '/login' });
    assert.deepEqual(accountLink({ roles: [] }), { key: 'login', href: '/login' });
  });
});

// The footer: call-to-action band, small links, the contact email as a mailto link,
// copyright and the map credit the tile licence requires.
describe('footer (§6.2)', () => {
  test('call-to-action band, small links, email, copyright and map credit', async () => {
    const doc = html(await request.get('/contact').expect(200));
    const footer = doc.querySelector('footer.site-footer');
    assert.deepEqual(
      footer.querySelectorAll('.site-footer__buttons a').map((a) => a.getAttribute('href')),
      ['/get-involved', '/contact'],
    );
    assert.ok(footer.querySelector('h2[data-cms-key="global.footer.cta_heading"]'));
    assert.deepEqual(
      footer.querySelectorAll('.site-footer__links a').map((a) => a.getAttribute('href')),
      [
        '/about',
        '/about/impact',
        '/about/accountability', // with every report and document (DECISIONS §152)
        '/privacy',
        '/accessibility',
        '/login', // final polish R37: staff sign in is the footer's last link
      ],
    );
    assert.equal(
      footer.querySelector('[data-cms-key="global.footer.copyright"]').text,
      `© ${new Date().getFullYear()} Solomon Rise & Care Association`,
    );
    assert.equal(footer.querySelector('[data-cms-key="global.footer.map_credit"]').text, 'Map data: Natural Earth (public domain)');
    assert.deepEqual(unmarkedText(footer), []);
  });

  test('the footer offers SRCA\'s contact email as a mailto link', async () => {
    const doc = html(await request.get('/').expect(200));
    const email = doc.querySelector('footer [data-cms-key="global.footer.email"]');
    assert.equal(email.rawTagName, 'a');
    assert.equal(email.getAttribute('href'), 'mailto:contact@solomonriseandcare.org');
    assert.equal(email.text, 'contact@solomonriseandcare.org');
  });
});

// The shared layout, rendered directly with chosen locals.
describe('layout template', () => {
  // Rendered directly so the cases the router cannot reach yet (a real address in the
  // email block, the Home map hook, extra assets, a flash) are still checked.
  async function renderLayout(locals = {}, cmsOverrides = {}, helperOverrides = {}) {
    const cms = helpersFor({ query: {}, session: {}, user: null });
    const value = cms.value;
    // Stands in for content an owner has published, without a database round trip.
    const patched = {
      ...cms,
      value: (key, opts) => (key in cmsOverrides ? cmsOverrides[key] : value(key, opts)),
      text: (key, opts = {}) => {
        if (!(key in cmsOverrides)) return cms.text(key, opts);
        const tag = opts.tag ?? 'span';
        return `<${tag}${renderAttrs({ 'data-cms-key': key, ...opts.attrs })}>${escapeHtml(cmsOverrides[key])}</${tag}>`;
      },
      isPlaceholder: (key) => (key in cmsOverrides ? false : cms.isPlaceholder(key)),
      ...helperOverrides,
    };
    return ejs.renderFile(join(ROOT_DIR, 'src/views/layouts/public.ejs'), {
      body: '<h1>Body</h1>',
      cms: patched,
      user: null,
      flash: null,
      currentPath: '/',
      asset: (p) => p,
      // app.locals.siteNav in the running app (src/content/siteNav.js).
      siteNav: SITE_NAV,
      ...locals,
    });
  }

  test('an email address typed into the footer becomes a mailto link', async () => {
    const out = parse(await renderLayout({}, { 'global.footer.email': 'hello@example.org' }));
    assert.equal(out.querySelector('footer a[href="mailto:hello@example.org"]').text, 'hello@example.org');
  });

  test('bodyClass, extra assets and a flash message reach the page', async () => {
    const out = parse(
      await renderLayout({
        bodyClass: 'site--map',
        styles: ['/css/tour.css'],
        scripts: ['/js/map/tour.js'],
        flash: { type: 'success', message: 'Thanks' },
        title: 'Our impact',
      }),
    );
    assert.equal(out.querySelector('body').getAttribute('class'), 'site site--map');
    assert.ok(out.querySelector('link[href="/css/tour.css"]'));
    assert.ok(out.querySelector('script[type="module"][src="/js/map/tour.js"]'));
    assert.equal(out.querySelector('main .flash.flash--success[role="status"]').text, 'Thanks');
    assert.equal(out.querySelector('title').text, 'Our impact · Solomon Rise & Care Association');
    assert.equal(out.querySelector('.draft-ribbon'), null, 'no draft ribbon on the public page');
  });

  test('a staff preview that shows drafts says so (§8.3)', async () => {
    const out = parse(await renderLayout({ previewMode: true }, {}, { draftsShown: () => 2 }));
    assert.ok(out.querySelector('.draft-ribbon[role="status"]'));
  });
});
