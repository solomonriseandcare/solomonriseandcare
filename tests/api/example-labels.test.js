// "Mark example projects with an Example label" (Julian, 2026-12-03; DECISIONS §151).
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
//   - everything else about examples stays: the public JSON (results and map pins) is
//     byte for byte the same either way, so the totals do not move and the API still
//     says which pins are examples; the admin keeps its Example badges;
//   - the switch: admins (settings.manage) only, saved with the card, audited
//     settings.update and named in Activity history; a Website editor sees it read-only
//     and gets 403; the card's was_<name> fields keep a page opened before someone
//     else's save from putting back the old value of a switch this person never touched.
//
// Set-up: one database with seed-demo.sql (every demo record is an example), plus one
// example document on Reports and documents and a portal link for the demo's example
// application, so every kind of public marker has something to mark. The settings are
// written straight to the table (and this process's settings cache cleared) for the
// page checks, and through the real form for the switch checks.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';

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
  const visible = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  if (/\(Example\)/.test(visible)) found.push('"(Example)"');
  return found;
}

const ctx = {};

before(async () => {
  // The demo shows every example row (show_example_data, seed.sql) and has no row for
  // the new setting: the default.
  await store('show_example_data', true);
  await store('show_example_projects', false);
  assert.equal(await db('settings').where({ key: KEY }).first(), undefined, 'a fresh database has no row: the code default applies');

  // An example document on Reports and documents (the demo seed has none).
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
    const res = await request.get(path);
    assert.equal(res.status, 200, `${path} answers`);
    const m = markers(res.text);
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
      '/about/reports', // the example document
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

  test('labels on: Home, Our impact and the project page mark the examples', async () => {
    await store(KEY, true);
    const home = (await page('/')).doc;
    assert.ok(home.querySelector('[data-cms-key="home.hero.example_chip"]'), 'the hero’s chip');
    assert.ok(markers((await page('/about/impact')).res.text).length, 'Our impact’s cards');
    const project = (await page(`/projects/${ctx.exampleSlugs[0]}`)).doc;
    assert.ok(project.querySelector('.page-hero .badge--example'), 'the project page’s hero');
    ctx.jsonOn = await json();
  });

  test('labels off: none of them do, and the public JSON (totals, pins) is unchanged', async () => {
    await store(KEY, false);
    for (const path of ['/', '/about/impact', '/our-work/education', ...ctx.exampleSlugs.map((s) => `/projects/${s}`)]) {
      assert.deepEqual(markers((await page(path)).res.text), [], path);
    }
    const home = (await page('/')).doc;
    assert.equal(home.querySelector('#story').getAttribute('data-example-labels'), '0');
    assert.equal(home.querySelector('#outro-p').getAttribute('data-cms-key'), 'home.outro.text');
    // The examples are still public and still left out of the totals; the API still says
    // which pins are examples (a partner reading it must not take them for SRCA's work).
    assert.deepEqual(await json(), ctx.jsonOn);
    assert.ok(JSON.parse(ctx.jsonOn[1]).features.some((f) => f.properties.isExample === true));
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
    assert.ok(doc.querySelector(`#${box.getAttribute('aria-describedby')}`), 'its help is tied to it');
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
