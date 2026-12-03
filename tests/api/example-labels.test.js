// "Mark example projects with an Example label" (Julian, 2026-12-03; DECISIONS §153).
//
// Example projects can show on the public site beside SRCA's own ("Show example projects
// on the website", show_example_projects, D7). Julian decided they must be able to show
// without any "Example" marker, as an admin's choice that can be turned back on: the
// setting label_example_projects, switched on Website → Projects on the website, in the
// Example projects card. A missing row means on, so deploying changes nothing.
//
// What this file proves:
//   - the setting: on by default (no row in a fresh database), boolean only;
//   - with it on (no row at all) every public page that showed a marker still does;
//   - with it off, no public page shows one: no .badge--example, no global.example_badge
//     block, no hero chip, no example closing text or note at the end of the tour, no
//     "Example" group in the inquiry form, no "(Example)" text; Home tells the tour
//     script (#story data-example-labels="0", tour.js) so the cards and dots it draws
//     carry none either. Checked on every public page the site links to (the crawl the
//     content-coverage test uses) with example data shown, as in a demo, and on Home,
//     Our impact and an example project's page with example data off and "Show example
//     projects on the website" on, as on production;
//   - with it off, no picture's description opens with "Example illustration:", the
//     words db/seed-demo.sql gives every sample picture (production's ten included):
//     the pages read the rest of the description (withoutExampleWords in
//     middleware/cmsLocals.js; the tour's twin in public/js/map/art.js agrees). On
//     production's set-up every public page is then free of the word "example" in what
//     a visitor reads or hears (text, alt, title, aria-label, label, placeholder), apart
//     from an explicit allow-list: the forms' "for example" help, "@example.org" in
//     placeholders, and the name of seed.sql's sample indicator "People reached
//     (example)", which only the full demo's projects record (production's phase 10
//     does not); the full demo's applicant page is left out of that word check (its
//     sample application's texts; production has none). On the full demo, other record
//     wording (story titles, open problems) says "Example" in the record's own words
//     and is not checked;
//   - everything else about examples stays: the public JSON (results and map pins) is
//     byte for byte the same either way, so the totals do not move and the API still
//     says which pins are examples; the admin keeps its Example badges;
//   - the switch: admins (settings.manage) only, saved with the card, audited
//     settings.update and named in Activity history; a Website editor sees it read-only
//     and gets 403; the card's was_<name> fields keep a page opened before someone
//     else's save from putting back the old value of a switch this person never touched.
//
// Set-up: one database with seed-demo.sql (every demo record is an example), plus one
// example document in Accountability's Reports and documents section (DECISIONS §152)
// and a portal link for the demo's example application, so every kind of public marker
// has something to mark. Our impact is read on every page of its list (12 projects a
// page, DECISIONS §154). The settings are written straight to the table (and this
// process's settings cache cleared) for the page checks, and through the real form for
// the switch checks.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';
import { impactPages } from '../helpers/impact.js';

const { request, agent, db } = await createTestApp({ files: ['seed-demo.sql'] });
const settings = await import('../../src/services/settings.js');
const portal = await import('../../src/services/portal.js');
const { ROOT_DIR } = await import('../../src/config.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');

const KEY = 'label_example_projects';
// The one editable "Example" wording (global.example_badge); the demo seed keeps its default.
const BADGE = REGISTRY_BY_KEY.get('global.example_badge').default;

/** Store a setting (null deletes the row: "never set") and forget this process's cached copy. */
async function store(key, value) {
  if (value === null) await db('settings').where({ key }).del();
  else await db('settings').insert({ key, value: JSON.stringify(value) }).onConflict('key').merge();
  settings.clearSettingsCache();
}

const isHtml = (res) => /text\/html/.test(res.headers['content-type'] ?? '');

/**
 * One crawled address as a visitor can page through it: Our impact's list shows 12
 * projects a page (DECISIONS §154), so its address (with or without a tag) is read on
 * every page of the list (tests/helpers/impact.js); any other address is one page.
 * Returns the status of the address itself and the HTML of each page (null: not HTML).
 */
async function readAll(path) {
  const url = new URL(path, 'http://x');
  if (url.pathname === '/about/impact') {
    const pages = await impactPages(request, { tag: url.searchParams.get('tag') ?? undefined });
    return { status: 200, htmls: pages.map((d) => d.raw) };
  }
  const res = await request.get(path);
  return { status: res.status, htmls: [res.status === 200 && isHtml(res) ? res.text : null] };
}

/**
 * Every example marker a visitor could see on one page, as readable strings (empty: none).
 * Scripts are left out of the text check: #tour-strings carries the CMS words the tour
 * may print, and the tour's own check is #story's data-example-labels.
 */
function markers(html) {
  const doc = parse(html, { comment: false });
  const found = [];
  const count = (sel, what) => {
    const n = doc.querySelectorAll(sel).length;
    if (n) found.push(`${n} × ${what}`);
  };
  count('.badge--example', '.badge--example');
  count('[data-cms-key="global.example_badge"]', 'global.example_badge');
  count('[data-cms-key="home.hero.example_chip"]', 'the hero’s example chip');
  count('[data-cms-key="home.outro.text_example"]', 'the example closing text');
  count('[data-cms-key="home.outro.example_note"]', 'the example note');
  const groups = doc.querySelectorAll('optgroup').filter((g) => g.getAttribute('label') === BADGE);
  if (groups.length) found.push(`${groups.length} × <optgroup label="${BADGE}">`);
  const alts = doc.querySelectorAll('img').filter((i) => EXAMPLE_ALT.test(i.getAttribute('alt') ?? ''));
  if (alts.length) found.push(`${alts.length} × <img alt="Example illustration: …">`);
  const visible = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  if (/\(Example\)/.test(visible)) found.push('"(Example)"');
  return found;
}

// The opening words of every sample picture's description (db/seed-demo.sql).
const EXAMPLE_ALT = /^\s*example illustration\b/i;

// What a visitor reads or hears that may say "example" on production's set-up with the
// labels off, each a recorded choice (see the header): form help, placeholder addresses
// and the full demo's sample indicator, which production's data never records.
const ALLOWED_EXAMPLE_WORDS = [/\bfor example\b/gi, /\b[\w.+-]+@example\.org\b/gi, /\bPeople reached \(example\)/gi];

/** Every "example" a visitor could read or hear on one page, outside the allow-list. */
function exampleWords(html) {
  const doc = parse(html.replace(/<script\b[\s\S]*?<\/script>/gi, ''), { comment: false });
  const said = [doc.text];
  for (const el of doc.querySelectorAll('[alt], [title], [aria-label], [label], [placeholder]')) {
    for (const name of ['alt', 'title', 'aria-label', 'label', 'placeholder']) if (el.hasAttribute(name)) said.push(el.getAttribute(name));
  }
  const found = [];
  for (let s of said) {
    for (const allowed of ALLOWED_EXAMPLE_WORDS) s = s.replace(allowed, '');
    for (const m of s.replace(/\s+/g, ' ').matchAll(/.{0,40}\bexamples?\b.{0,40}/gi)) found.push(m[0].trim());
  }
  return found;
}

const ctx = {};

before(async () => {
  // The demo shows every example row (show_example_data, seed.sql) and has no row for
  // the new setting: the default.
  await store('show_example_data', true);
  await store('show_example_projects', false);
  assert.equal(await db('settings').where({ key: KEY }).first(), undefined, 'a fresh database has no row: the code default applies');

  // An example document in Accountability's Reports and documents (the demo seed has none).
  const bytes = Buffer.from('%PDF-1.4\n% example\n');
  const [m] = await db('media')
    .insert({ kind: 'document', mime_type: 'application/pdf', byte_size: bytes.length, sha256: 'e'.repeat(64), review_status: 'approved', people_in_photo: 'none', is_example: true })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data: bytes });
  await db('public_documents').insert({ title: 'Example annual report', category: 'annual_report', media_id: m.id, is_published: true, published_at: new Date() });

  // The demo's example application, with a working portal link (it arrives by email).
  const app = await db('applications').where({ is_example: true }).orderBy('id').first('id');
  ctx.portalPath = portal.portalPath((await portal.issueToken(app.id)).token);

  ctx.exampleSlugs = await db('projects').where({ is_example: true, is_published: true }).orderBy('id').pluck('slug');
  assert.ok(ctx.exampleSlugs.length >= 10, 'the demo’s example projects');
  ctx.business = await db('business_profiles').where({ is_published: true, is_example: true }).orderBy('id').first('slug');
  ctx.problem = await db('open_problems').where({ is_example: true }).orderBy('id').first('slug');

  // Every public page the site links to, as the content-coverage test finds them.
  const routes = await publicRoutes(ROOT_DIR);
  const found = await discoverPages({
    routes,
    samples: {
      '/invite/:token': ['/invite/this-link-does-not-exist'],
      '/get-involved/universities/my/:token': [ctx.portalPath],
      '/unsubscribe/:token': ['/unsubscribe/this-link-does-not-exist'],
      '/our-work/:pillar': ['/our-work/education', '/our-work/basic-needs', '/our-work/job-creation'],
      '/our-businesses/:slug': [`/our-businesses/${ctx.business.slug}`],
    },
    get: async (p) => {
      const res = await request.get(p);
      return { status: res.status, html: isHtml(res) && res.status === 200 ? res.text : null };
    },
  });
  assert.deepEqual(found.missing, [], 'every dynamic route has a page');
  ctx.pages = found.pages.filter((p) => p.status === 200).map((p) => p.path);
  for (const slug of ctx.exampleSlugs) if (!ctx.pages.includes(`/projects/${slug}`)) ctx.pages.push(`/projects/${slug}`);
  if (!ctx.pages.includes(ctx.portalPath)) ctx.pages.push(ctx.portalPath);
});

/** Each crawled page's markers: { path: [marker, …] } for the pages that have any. */
async function crawlMarkers() {
  const out = {};
  for (const path of ctx.pages) {
    const { status, htmls } = await readAll(path);
    assert.equal(status, 200, `${path} answers`);
    const m = htmls.flatMap((html) => markers(html ?? ''));
    if (m.length) out[path] = m;
  }
  return out;
}

const page = async (path) => {
  const res = await request.get(path).expect(200);
  return { res, doc: parse(res.text, { comment: false }) };
};

describe('the setting', () => {
  test('on by default (a missing row means labels shown), boolean only, named in Activity history’s words', async () => {
    assert.equal(settings.SETTING_DEFAULTS[KEY], true);
    assert.equal(await settings.getSetting(KEY), true);
    assert.equal(settings.SETTING_SCHEMAS[KEY].safeParse(false).success, true);
    assert.equal(settings.SETTING_SCHEMAS[KEY].safeParse('false').success, false);
    // A row that no longer fits its type reads as the default, like every setting.
    await db('settings').insert({ key: KEY, value: JSON.stringify('off') });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting(KEY), true);
    await store(KEY, null);
  });

  test('a sample picture’s description without "Example illustration:", the same on the pages and in the tour', async () => {
    const { withoutExampleWords: server } = await import('../../src/middleware/cmsLocals.js');
    const { withoutExampleWords: tour } = await import('../../public/js/map/art.js');
    const cases = [
      ['Example illustration: a row of taps, a soap holder and basins.', 'A row of taps, a soap holder and basins.'],
      ['  example ILLUSTRATION :  a canoe carrying books.', 'A canoe carrying books.'],
      ['Example illustration:', null], // nothing left: the page's "Photo from {project}" words
      ['A row of taps. Example illustration: not at the start.', 'A row of taps. Example illustration: not at the start.'],
      ['Example illustrations of taps', 'Example illustrations of taps'], // not the seed's opening words
      ['', ''],
      [null, null],
      [undefined, undefined],
    ];
    for (const [alt, want] of cases) {
      assert.equal(server(alt), want, `server: ${alt}`);
      assert.equal(tour(alt), want, `tour: ${alt}`);
    }
  });
});

describe('labels on (the default: no row), example data shown', () => {
  before(() => store(KEY, null));

  test('every kind of public marker is still there', async () => {
    const found = await crawlMarkers();
    const expect = [
      '/', // the hero chip and the example closing text
      '/about/impact', // project cards
      `/projects/${ctx.exampleSlugs[0]}`, // the hero badge
      '/our-work/education', // project cards
      '/get-involved', // the inquiry form's "Example" group
      '/get-involved/donate', // Donate's project choices
      '/get-involved/universities', // problems and teams
      `/get-involved/universities/apply/${ctx.problem.slug}`,
      `/our-businesses/${ctx.business.slug}`,
      '/about/accountability', // the example document (Reports and documents is its section, DECISIONS §152)
      ctx.portalPath, // the applicant's page
    ];
    for (const path of expect) assert.ok(found[path], `${path} shows an example marker`);
    const home = (await page('/')).doc;
    assert.ok(home.querySelector('#hero .kick [data-cms-key="home.hero.example_chip"]'), 'the hero’s chip');
    assert.equal(home.querySelector('#outro-p').getAttribute('data-cms-key'), 'home.outro.text_example', 'every stop is an example');
    assert.equal(home.querySelector('#story').hasAttribute('data-example-labels'), false, 'the tour script labels examples');
    const getInvolved = (await page('/get-involved')).doc;
    assert.ok(getInvolved.querySelectorAll('optgroup').some((g) => g.getAttribute('label') === BADGE), 'the "Example" group');
  });
});

describe('labels off, example data shown', () => {
  before(() => store(KEY, false));

  test('no public page shows any example marker', async () => {
    assert.deepEqual(await crawlMarkers(), {});
  });

  test('Home: the tour shows every stop as a normal one, and its script is told so', async () => {
    const { doc } = await page('/');
    assert.equal(doc.querySelector('#story').getAttribute('data-example-labels'), '0');
    assert.equal(doc.querySelector('#hero .kick .chip'), null, 'no chip');
    assert.equal(doc.querySelector('#outro-p').getAttribute('data-cms-key'), 'home.outro.text', 'the usual closing words');
    assert.equal(doc.querySelector('#outro-note'), null, 'no note about the badge');
  });

  test('the inquiry form lists example projects with the others, in one list', async () => {
    const { doc } = await page('/get-involved');
    const select = doc.querySelector('#inq-project');
    assert.equal(select.querySelectorAll('optgroup').length, 0);
    const listed = select.querySelectorAll('option').map((o) => o.getAttribute('value'));
    for (const slug of ctx.exampleSlugs.slice(0, 3)) assert.ok(listed.includes(slug), `${slug} is offered`);
  });

  test('the Website editor’s frame shows the page as visitors see it; the admin keeps its badges', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    const framed = await a.get(`/projects/${ctx.exampleSlugs[0]}?edit=1`).expect(200);
    assert.deepEqual(markers(framed.text), []);
    const list = await a.get('/admin/projects').expect(200);
    assert.ok(parse(list.text).querySelector('.badge--example'), 'staff still see which projects are examples');
  });
});

describe('production: example data off, “Show example projects on the website” on', () => {
  before(async () => {
    await store('show_example_data', false);
    await store('show_example_projects', true);
  });

  const json = async () => [(await request.get('/api/public/results').expect(200)).text, (await request.get('/api/public/map-pins').expect(200)).text];

  const exampleAlts = (doc) => doc.querySelectorAll('main img').map((i) => i.getAttribute('alt') ?? '').filter((a) => EXAMPLE_ALT.test(a));

  test('labels on: Home, Our impact and the project page mark the examples', async () => {
    await store(KEY, true);
    const home = (await page('/')).doc;
    assert.ok(home.querySelector('[data-cms-key="home.hero.example_chip"]'), 'the hero’s chip');
    const impact = await impactPages(request);
    assert.ok(impact.some((d) => markers(d.raw).length), 'Our impact’s cards');
    // The sample pictures' descriptions say so in their own words, as stored (every
    // page of the list).
    ctx.impactAlts = impact.flatMap(exampleAlts);
    assert.ok(ctx.impactAlts.length, 'Our impact’s cards read "Example illustration: …"');
    const project = (await page(`/projects/${ctx.exampleSlugs[0]}`)).doc;
    assert.ok(project.querySelector('.page-hero .badge--example'), 'the project page’s hero');
    ctx.jsonOn = await json();
  });

  test('labels off: none of them do, and the public JSON (totals, pins) is unchanged', async () => {
    await store(KEY, false);
    for (const path of ['/', '/our-work/education', ...ctx.exampleSlugs.map((s) => `/projects/${s}`)]) {
      assert.deepEqual(markers((await page(path)).res.text), [], path);
    }
    // Our impact: every page of its list (12 projects a page, DECISIONS §154).
    const impact = await impactPages(request);
    for (const d of impact) assert.deepEqual(markers(d.raw), [], d.path);
    // The same pictures, described without the opening words.
    const alts = impact.flatMap((d) => d.querySelectorAll('main img').map((i) => i.getAttribute('alt')));
    for (const a of ctx.impactAlts) {
      const rest = a.replace(/^\s*example illustration\s*:\s*/i, '');
      assert.ok(alts.includes(rest[0].toUpperCase() + rest.slice(1)), `"${a}" is read as its description alone`);
    }
    const home = (await page('/')).doc;
    assert.equal(home.querySelector('#story').getAttribute('data-example-labels'), '0');
    assert.equal(home.querySelector('#outro-p').getAttribute('data-cms-key'), 'home.outro.text');
    // The examples are still public and still left out of the totals; the API still says
    // which pins are examples (a partner reading it must not take them for SRCA's work).
    assert.deepEqual(await json(), ctx.jsonOn);
    assert.ok(JSON.parse(ctx.jsonOn[1]).features.some((f) => f.properties.isExample === true));
  });

  test('labels off: no public page says "example" to a visitor, apart from the allow-list', async () => {
    await store(KEY, false);
    const said = {};
    let checked = 0;
    for (const path of ctx.pages) {
      const { status, htmls } = await readAll(path);
      if (status !== 200 || htmls.includes(null)) continue; // e.g. an example applicant's page, hidden with example data off
      checked += 1;
      // The applicant's own page (a private link) is the full demo's sample application,
      // whose texts say "Example" in the record's own words; production has no example
      // applications (seed-demo phase 7 is never loaded there). Its badge is checked.
      const found = htmls.flatMap((html) => [...markers(html), ...(path === ctx.portalPath ? [] : exampleWords(html))]);
      if (found.length) said[path] = found;
    }
    assert.ok(checked >= 40, `the crawl reached the public pages (${checked})`);
    assert.deepEqual(said, {});
  });

  after(async () => {
    await store('show_example_data', true);
    await store('show_example_projects', false);
    await store(KEY, null);
  });
});

describe('the switch on Website → Projects on the website', () => {
  const POST = '/admin/website/example-projects';
  const stored = async () => (await db('settings').where({ key: KEY }).first('value'))?.value;
  const audits = () => db('audit_log').where({ action: 'settings.update', entity_id: KEY }).orderBy('id');

  before(async () => {
    await store(KEY, null);
    await store('show_example_projects', true);
    ctx.admin = await createUser({ roles: ['admin'] });
    ctx.adminAgent = agent();
    ctx.csrf = (await signIn(ctx.adminAgent, ctx.admin)).csrfToken;
  });

  test('an admin sees it in the Example projects card, on by default, with the stored values as was_ fields', async () => {
    const doc = parse((await ctx.adminAgent.get('/admin/website?page=projects').expect(200)).text);
    const box = doc.querySelector('.web-examples #label-example-projects');
    assert.ok(box, 'the checkbox, in the card');
    assert.equal(box.getAttribute('type'), 'checkbox');
    assert.equal(box.getAttribute('name'), 'label');
    assert.ok(box.hasAttribute('checked'), 'on by default');
    assert.equal(doc.querySelector('label[for="label-example-projects"]').text.trim(), 'Mark example projects with an Example label');
    const help = doc.querySelector(`#${box.getAttribute('aria-describedby')}`);
    assert.ok(help, 'its help is tied to it');
    // The help says what "off" covers: example data inside real projects too, and the
    // Website editor's view of the pages (which follows the switch); only the admin's
    // own lists keep the label.
    assert.match(help.text, /example figures, photos or stories/);
    assert.match(help.text, /Website editor’s view of the pages too/);
    assert.match(help.text, /The admin’s own lists always show the label/);
    assert.equal(box.closest('form').getAttribute('action'), POST, 'saved with the card');
    assert.equal(doc.querySelector('.web-examples input[name="was_label"]').getAttribute('value'), '1');
    assert.equal(doc.querySelector('.web-examples input[name="was_show"]').getAttribute('value'), '1');
  });

  test('saving with it unticked turns the labels off: audited settings.update and named in Activity history', async () => {
    await ctx.adminAgent.post(POST).type('form').send({ _csrf: ctx.csrf, show: '1', was_show: '1', was_label: '1' }).expect(303);
    assert.equal(await stored(), false);
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting(KEY), false);
    assert.equal(await settings.getSetting('show_example_projects'), true, 'the other switch is untouched');
    const [entry] = await audits();
    assert.equal(entry.actor_user_id, ctx.admin.id);
    assert.deepEqual(entry.before, { [KEY]: true });
    assert.deepEqual(entry.after, { [KEY]: false });
    const activity = await ctx.adminAgent.get(`/admin/activity/${entry.id}`).expect(200);
    assert.match(activity.text, /Setting: Mark example projects with an Example label/);
    const doc = parse((await ctx.adminAgent.get('/admin/website?page=projects').expect(200)).text);
    assert.equal(doc.querySelector('#label-example-projects').hasAttribute('checked'), false, 'the card shows it off');
    assert.equal(doc.querySelector('.web-examples input[name="was_label"]').getAttribute('value'), '');
    // And back on.
    await ctx.adminAgent.post(POST).type('form').send({ _csrf: ctx.csrf, show: '1', was_show: '1', label: '1', was_label: '' }).expect(303);
    assert.equal(await stored(), true);
    assert.equal((await audits()).length, 2);
  });

  test('a page opened before someone else’s save writes only the switch this person changed (was_<name>)', async () => {
    // Drawn with both on; then another admin turns the labels off.
    await store(KEY, false);
    // This person turns "Show" off and leaves the label box as they saw it (ticked).
    await ctx.adminAgent.post(POST).type('form').send({ _csrf: ctx.csrf, label: '1', was_show: '1', was_label: '1' }).expect(303);
    assert.equal(await stored(), false, 'the other admin’s change stays');
    assert.equal((await db('settings').where({ key: 'show_example_projects' }).first('value')).value, false, 'this person’s change is saved');
    // The other way round: drawn with labels off and Show off; someone turns Show on;
    // this person only ticks the label box.
    await store('show_example_projects', true);
    await ctx.adminAgent.post(POST).type('form').send({ _csrf: ctx.csrf, label: '1', was_show: '', was_label: '' }).expect(303);
    assert.equal(await stored(), true);
    assert.equal((await db('settings').where({ key: 'show_example_projects' }).first('value')).value, true, 'Show stays on');
    // A page from before the label switch existed (no label, no was_ fields) leaves the
    // labels alone, as the old form did nothing to them.
    await store(KEY, false);
    await ctx.adminAgent.post(POST).type('form').send({ _csrf: ctx.csrf, show: '1' }).expect(303);
    assert.equal(await stored(), false);
    await store(KEY, null);
  });

  test('a Website editor sees it read-only; the route answers 403 and changes nothing', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const e = agent();
    const { csrfToken } = await signIn(e, editor);
    const doc = parse((await e.get('/admin/website?page=projects').expect(200)).text);
    assert.equal(doc.querySelector('#label-example-projects'), null);
    assert.match(doc.querySelector('.web-examples').text.replace(/\s+/g, ' '), /Mark example projects with an Example label: On/);
    await e.post(POST).type('form').send({ _csrf: csrfToken, show: '1', was_show: '1', was_label: '1' }).expect(403);
    assert.equal(await stored(), undefined);
    assert.equal((await audits()).filter((a) => a.actor_user_id === editor.id).length, 0);
  });
});
