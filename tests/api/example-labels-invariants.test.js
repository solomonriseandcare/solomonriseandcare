// "Mark example projects with an Example label" changes labels and nothing else
// (Julian, 2026-12-03; DECISIONS §153, with §122 for example projects on the live site,
// §152 for Accountability's documents, §154 for Our impact's pages of 12 and §155 for
// its count line, which says the page and never a number of projects).
//
// The build session asked for this before it verifies the release. The database is set
// up as production is: "Show example projects on the website" on, "show example data"
// off, the demo seed's example projects present (db/seed-demo.sql; production holds
// phases 2-9 and phase 10, so all 16 example projects), and SRCA's own work beside them:
// two real, live projects with approved real figures, one of them a stop on the map.
// Every check runs with the labels off and then on, and the two answers are compared.
//
// What is proven, labels off and on, against numbers this file writes itself
// (REAL_TOTALS, REAL_FIGURES), so a check can't agree with a wrong answer by reading it:
//   (i)   Our impact: the three figures are the real-only ones; the count line says only
//         which page of the list this is ("Page 1 of 2"), and no page of the list
//         states a number of projects anywhere (every page, 12 a page);
//   (ii)  the headline figures on Home and Our impact are the real-only ones and
//         Accountability shows none; Home's tour data (#pins-data) is the map API's body,
//         with the same real and example stops either way; /api/public/results (the
//         public totals) counts only SRCA's own entries; "About 115 people" (About) is
//         CMS text, the same either way;
//   (iii) the quarterly report's facts (collectFacts and forAi in services/public-safe.js,
//         and the template draft made from them) name only SRCA's own projects, stories
//         and figures;
//   (iv)  no example project is offered on Donate (the choices of
//         /get-involved/donate), in the forms' project list, or behind a "Help with this
//         project" link (/get-involved?project=<slug>) on any public page;
//   (v)   there is no sitemap (GET /sitemap.xml is a 404 and robots.txt names none); the
//         Open Graph, Twitter and description tags of every page, an example project's
//         included, are the same either way and carry no example figure; the footer's
//         share link and caption are the Share kit's, not the page's; the flyers'
//         figures (keyFigures) are the real-only ones and no example picture is offered
//         for a flyer.
// And, across every public page the site links to (every page of Our impact too):
// every number a visitor reads, every social tag and the tour's JSON are the same with
// the labels off and on.
//
// Our impact's count line used to state how many cards the list shows ("Showing 1 to
// 12 of 18 projects" here, 16 of them example projects), the one number a visitor read
// that included example projects. Julian chose on 2026-12-03 (DECISIONS §155) that it
// says only the page ("Page 1 of 2", nothing when the list fits on one page), so with
// example projects shown, labels off or on, Our impact states no number of projects at
// all; countLineProblems below checks every page of the list for one, and "The checks
// catch an example that counts" shows it reports the old line. The tour's stop count
// still counts the stops the tour shows.
//
// Known caveat: with show_example_data TRUE (local seeds only, never production) the
// Donate page's featured list includes example projects (donateProjects in
// src/routes/public.js keeps them so a local demo has choices), as do the forms'
// project list and "Help with this project" (on the tour and the project pages), and
// the public totals and the three figures count example entries (v_public_results);
// production keeps show_example_data false. "The checks catch an example that counts"
// below shows that this file's checks report exactly that when the setting is on.
//
// "The checks catch an example that counts" also shows the checks are not vacuous: an
// example project turned into a counted one, or SRCA's real project marked as an example,
// is reported by the totals, figures, offers (Donate, the forms, Help links), quarterly
// report and map checks.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { impactPages, projectTotals } from '../helpers/impact.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const settings = await import('../../src/services/settings.js');
const { collectFacts, forAi } = await import('../../src/services/public-safe.js');
const { templateDraft, quarterOf } = await import('../../src/services/quarterly-reports.js');
const { keyFigures } = await import('../../src/routes/public.js');
const { flyerPhotoChoices } = await import('../../src/services/share-kit.js');
const { ROOT_DIR } = await import('../../src/config.js');

const LABELS = 'label_example_projects';

/** Store a setting (null deletes the row) and forget this process's cached copy. */
async function store(key, value) {
  if (value === null) await db('settings').where({ key }).del();
  else await db('settings').insert({ key, value: JSON.stringify(value) }).onConflict('key').merge();
  settings.clearSettingsCache();
}

// SRCA's own projects for this file. Each approved entry is the only real entry of its
// indicators, so the real-only totals are known here, not read back from the views.
const REAL = [
  {
    slug: 'invariants-real-wash-stations',
    name: 'Invariants real wash stations',
    focus: 'water',
    area: 'Honiara',
    lat: -9.44,
    lon: 159.98,
    pin: true, // a stop on the map: featured, so offered on Donate
    values: { wash_stations_built: 12, employees: 5, people_served: 40 },
  },
  {
    slug: 'invariants-real-school-fees',
    name: 'Invariants real school fees',
    focus: 'edu',
    area: 'Auki',
    lat: -8.77,
    lon: 160.7,
    pin: false, // a dot on the map, not a stop: not featured, not on Donate
    values: { people_served: 30 },
  },
];
const REAL_SLUGS = REAL.map((p) => p.slug).sort();
/** The organisation-wide totals (v_public_results): only SRCA's entries count. */
const REAL_TOTALS = { employees: 5, people_served: 70, wash_stations_built: 12 };
/**
 * The three headline figures (the key_figures default): Education's share of people
 * served (the school fees project's 30), wash stations built (12), employees (5).
 */
const REAL_FIGURES = ['30', '12', '5'];
/** Donate's project choices besides "where it's needed most": the real featured project (the real stop). */
const REAL_DONATE = ['invariants-real-wash-stations'];

const ctx = {};

const isHtml = (res) => /text\/html/.test(res.headers['content-type'] ?? '');
const doc = (html) => parse(html, { comment: false });
const withoutScripts = (html) => html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
/** An object's entries in key order, as JSON: two totals compare equal when they hold the same numbers. */
const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const figureNumbers = (d) => d.querySelectorAll('.impact-figure .impact-figure__number').map((n) => n.text.trim());

/**
 * What is wrong with Our impact's count line, over every page of one filter's list
 * (empty: all holds). With several pages each page says "Page N of M", in order; with
 * one page there is no count line; and no page states a number of projects anywhere
 * (projectTotals: its text, aria-labels, title, description and social tags).
 * @param {Array<import('node-html-parser').HTMLElement & {path: string}>} pages page 1 first
 */
function countLineProblems(pages) {
  const out = [];
  for (const [i, p] of pages.entries()) {
    const line = p.querySelector('.impact-projects__count')?.text.replace(/\s+/g, ' ').trim() ?? null;
    const want = pages.length > 1 ? `Page ${i + 1} of ${pages.length}` : null;
    if (line !== want) out.push(`${p.path} says ${line === null ? 'nothing' : `"${line}"`} where it should say ${want === null ? 'nothing' : `"${want}"`}`);
    for (const t of projectTotals(p)) out.push(`${p.path} states a number of projects: "${t}"`);
  }
  return out;
}

/**
 * One address as a visitor can page through it: Our impact (with or without a tag) is
 * read on every page of its list (tests/helpers/impact.js), any other address once.
 * @returns {Promise<string[]>} the HTML of each page
 */
async function readAll(path) {
  const url = new URL(path, 'http://x');
  if (url.pathname === '/about/impact') return (await impactPages(request, { tag: url.searchParams.get('tag') ?? undefined })).map((d) => d.raw);
  const res = await request.get(path);
  assert.equal(res.status, 200, `${path} answers`);
  assert.ok(isHtml(res), `${path} is a page`);
  return [res.text];
}

/** What a page says that the switch must not change: its numbers, its social tags and the tour's data. */
function pageFacts(html) {
  const d = doc(withoutScripts(html));
  const tags = doc(html)
    .querySelectorAll('meta')
    .filter((m) => /^(og:|twitter:)/.test(m.getAttribute('property') ?? m.getAttribute('name') ?? '') || m.getAttribute('name') === 'description')
    .map((m) => `${m.getAttribute('property') ?? m.getAttribute('name')}=${m.getAttribute('content')}`);
  const json = doc(html)
    .querySelectorAll('script#pins-data, script#project-dots')
    .map((s) => `${s.id}=${s.text}`);
  return { numbers: d.querySelector('body')?.text.match(/\d[\d,.]*/g) ?? [], tags, json };
}

/** Every public page's facts (pageFacts), the "Help with this project" and project choices that name an example project. */
async function crawl() {
  const facts = {};
  const exampleOffers = [];
  for (const path of ctx.pages) {
    const htmls = await readAll(path);
    facts[path] = htmls.map(pageFacts);
    for (const html of htmls) {
      const d = doc(html);
      for (const a of d.querySelectorAll('a[href*="project="]')) {
        const slug = new URL(a.getAttribute('href'), 'http://x').searchParams.get('project');
        if (ctx.exampleSlugs.includes(slug)) exampleOffers.push(`${path}: a link offers ${slug}`);
      }
      for (const c of d.querySelectorAll('option[value], input[name="project"]')) {
        if (ctx.exampleSlugs.includes(c.getAttribute('value'))) exampleOffers.push(`${path}: a project choice offers ${c.getAttribute('value')}`);
      }
    }
  }
  return { facts, exampleOffers };
}

/**
 * The checks (i)-(v) that read a number, a choice or a fact, as a list of what is wrong
 * (empty: all hold). A list rather than asserts, so "The checks catch an example that
 * counts" can show which checks report a given mistake.
 */
async function problems() {
  const out = [];
  const say = (where, what) => out.push(`${where}: ${what}`);

  // (ii) The public totals: exactly SRCA's own entries, none flagged as example.
  const results = (await request.get('/api/public/results').expect(200)).body;
  const totals = Object.fromEntries(results.filter((r) => r.value != null).map((r) => [r.key, Number(r.value)]));
  if (sorted(totals) !== sorted(REAL_TOTALS)) say('totals', `/api/public/results reads ${sorted(totals)}, SRCA's own entries make ${sorted(REAL_TOTALS)}`);
  if (results.some((r) => r.isExample)) say('totals', 'a public result is flagged as including example data');

  // (i), (ii) The three figures: Home, Our impact (every page of the list), the flyers'.
  const home = doc((await request.get('/').expect(200)).text);
  if (figureNumbers(home).join() !== REAL_FIGURES.join()) say('figures', `Home shows ${figureNumbers(home)}, SRCA's own are ${REAL_FIGURES}`);
  const impact = await impactPages(request);
  for (const p of impact) if (figureNumbers(p).join() !== REAL_FIGURES.join()) say('figures', `${p.path} shows ${figureNumbers(p)}, SRCA's own are ${REAL_FIGURES}`);
  const flyers = (await keyFigures()).map((f) => f.value);
  if (flyers.join() !== REAL_FIGURES.join()) say('figures', `the flyers' figures (keyFigures) are ${flyers}, SRCA's own are ${REAL_FIGURES}`);
  const accountability = doc((await request.get('/about/accountability').expect(200)).text);
  if (accountability.querySelectorAll('.impact-figure').length) say('figures', 'Accountability shows impact figures');

  // (i) The count line says which page of the list this is and no page states a number
  // of projects, though the list shows the example projects (DECISIONS §155), with
  // every tag too; the list holds SRCA's own projects.
  for (const problem of countLineProblems(impact)) say('count line', problem);
  for (const tag of ctx.tags) for (const problem of countLineProblems(await impactPages(request, { tag }))) say('count line', problem);
  const cards = impact.flatMap((p) => p.querySelectorAll('[data-impact-card] .impact-card__link').map((a) => a.getAttribute('href').replace('/projects/', '')));
  if (impact.length !== Math.ceil(cards.length / 12)) say('list', `Our impact's ${cards.length} cards take ${impact.length} pages`);
  const realCards = cards.filter((s) => !ctx.exampleSlugs.includes(s)).sort();
  if (realCards.join() !== REAL_SLUGS.join()) say('list', `Our impact lists SRCA's ${realCards}, not ${REAL_SLUGS}`);

  // (ii) The map: Home's #pins-data is the API's body; the real and example stops.
  const pinsBody = (await request.get('/api/public/map-pins').expect(200)).text;
  if (home.querySelector('#pins-data')?.text !== pinsBody) say('map', "Home's #pins-data is not the map API's body");
  const pins = JSON.parse(pinsBody).features.map((f) => ({ ...f.properties, slug: ctx.pinProject.get(String(f.properties.id)) }));
  const realStops = pins.filter((p) => !p.isExample).map((p) => p.slug).sort();
  const exampleStops = pins.filter((p) => p.isExample).length;
  if (realStops.join() !== REAL.filter((p) => p.pin).map((p) => p.slug).sort().join()) say('map', `the real stops are ${realStops}`);
  if (exampleStops !== ctx.exampleStops) say('map', `${exampleStops} example stops, not ${ctx.exampleStops}`);
  for (const p of pins) if (p.isExample !== ctx.exampleSlugs.includes(p.slug)) say('map', `the stop ${p.slug} is flagged unlike its project`);

  // (iv) Donate's choices, and the forms' project list on Get involved.
  const donate = doc((await request.get('/get-involved/donate').expect(200)).text);
  const choices = donate.querySelectorAll('#inq-project input[name="project"]').map((i) => i.getAttribute('value')).filter((v) => v !== '_general');
  if (choices.sort().join() !== REAL_DONATE.join()) say('offers', `Donate offers ${choices}, SRCA's featured projects are ${REAL_DONATE}`);
  const options = doc((await request.get('/get-involved').expect(200)).text)
    .querySelectorAll('#inq-project option')
    .map((o) => o.getAttribute('value'))
    .filter(Boolean);
  if (options.sort().join() !== REAL_SLUGS.join()) say('offers', `Get involved's project list is ${options}, SRCA's projects are ${REAL_SLUGS}`);
  // The tour card's "Help with this project" (projectSlug, null for a project that takes no help).
  for (const p of pins) if (ctx.exampleSlugs.includes(p.slug) && p.projectSlug) say('offers', `the tour offers help with ${p.slug}`);
  // A few example project pages here; the crawl below reads every public page for it.
  for (const slug of ctx.exampleSlugs.slice(0, 4)) {
    const page = doc((await request.get(`/projects/${slug}`).expect(200)).text);
    if (page.querySelector('a[href^="/get-involved?project="]')) say('offers', `/projects/${slug} has "Help with this project"`);
  }

  // (iii) The quarterly report's facts, this quarter and over every year of the seeds.
  for (const period of [ctx.quarter, { start: '2020-01-01', end: '2030-12-31', months: '2020 to 2030', label: 'All' }]) {
    const facts = await collectFacts({ periodStart: period.start, periodEnd: period.end });
    const named = facts.projects.map((p) => p.slug).sort();
    if (named.join() !== REAL_SLUGS.join()) say('quarterly', `${period.start}: the facts name ${named}`);
    const org = Object.fromEntries(facts.organisationFigures.map((f) => [f.key, f.value]));
    for (const [k, v] of Object.entries(REAL_TOTALS)) if (org[k] !== v) say('quarterly', `${period.start}: ${k} is ${org[k]}, SRCA's own entries make ${v}`);
    const storyIds = facts.projects.flatMap((p) => p.stories.map((s) => s.id));
    if (storyIds.some((id) => ctx.exampleStoryIds.includes(id))) say('quarterly', `${period.start}: an example story is in the facts`);
    const draft = JSON.stringify(templateDraft(facts, { ...period, label: period.label ?? period.start }));
    for (const name of ctx.exampleNames) if (draft.includes(name)) say('quarterly', `${period.start}: the template draft names ${name}`);
    const ai = JSON.stringify(await forAi({ periodStart: period.start, periodEnd: period.end }));
    for (const name of ctx.exampleNames) if (ai.includes(name)) say('quarterly', `${period.start}: the facts for Claude name ${name}`);
  }
  return out;
}

before(async () => {
  // Production's switches; no key_figures row, so the three figures are the default's.
  await store('show_example_data', false);
  await store('show_example_projects', true);
  await store(LABELS, null);
  await store('key_figures', null);

  ctx.exampleSlugs = await db('projects').where({ is_example: true, is_published: true }).orderBy('id').pluck('slug');
  assert.equal(ctx.exampleSlugs.length, 16, 'the demo seed’s 16 example projects (phases 2 and 10)');
  ctx.exampleNames = await db('projects').where({ is_example: true }).pluck('name');
  ctx.exampleStoryIds = (await db('stories as s').join('projects as p', 'p.id', 's.project_id').where('p.is_example', true).orWhere('s.is_example', true).pluck('s.id')).map(String);
  assert.ok(ctx.exampleStoryIds.length > 0, 'the demo has example stories to keep out');

  // SRCA's own projects, written the way production's are: published, live, an approved
  // entry each (by a reviewer), one with a published pin.
  const [field, reviewer] = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  const type = await db('project_types').orderBy('id').first('id');
  const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
  ctx.quarter = quarterOf(today);
  for (const [i, r] of REAL.entries()) {
    const focus = await db('focus_areas').where({ key: r.focus }).first('id');
    const province = await db('provinces').orderBy('id').first('id');
    const [p] = await db('projects')
      .insert({ slug: r.slug, name: r.name, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: r.area, public_lat: r.lat, public_lon: r.lon, status: 'active', start_date: '2026-01-05', is_published: true, is_example: false })
      .returning('id');
    r.id = p.id;
    const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: `${r.name}: SRCA's own work (test).` }).returning('id');
    await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id, published_at: db.fn.now() });
    const entry = randomUUID();
    await db('field_reports').insert({
      id: entry,
      project_id: p.id,
      entry_type: 'visit',
      submitted_by: field.id,
      device_created_at: new Date(),
      visit_date: today,
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: reviewer.id,
      reviewed_at: new Date(),
      client_app_version: 'test',
    });
    for (const [key, value] of Object.entries(r.values)) {
      const metric = await db('metric_definitions').where({ key }).first('id');
      await db('field_metric_values').insert({ report_id: entry, metric_definition_id: metric.id, value });
    }
    if (r.pin) {
      const [pin] = await db('map_pins').insert({ project_id: p.id, status: 'published', tour_order: 90 + i, published_at: db.fn.now() }).returning('id');
      const [pv] = await db('map_pin_versions').insert({ map_pin_id: pin.id, version_no: 1, card_text: `${r.name}, a real stop (test).`, art_key: 'tank' }).returning('id');
      await db('map_pins').where({ id: pin.id }).update({ published_version_id: pv.id, draft_version_id: pv.id });
    }
  }
  // Each stop's project (a business's stop links to its business page, not the project's).
  ctx.pinProject = new Map((await db('map_pins as mp').join('projects as p', 'p.id', 'mp.project_id').select('mp.id', 'p.slug')).map((r) => [String(r.id), r.slug]));
  ctx.exampleStops = Number(
    (
      await db('map_pins as mp')
        .join('projects as p', 'p.id', 'mp.project_id')
        .where({ 'p.is_example': true, 'p.is_published': true, 'mp.status': 'published' })
        .whereNull('mp.deleted_at')
        .whereNotNull('mp.published_version_id')
        .count('* as n')
    )[0].n,
  );
  assert.ok(ctx.exampleStops >= 10, 'the example projects are stops on the tour');
  // Our impact's tag filter: the count line is checked on every tag's pages as well.
  ctx.tags = doc((await request.get('/about/impact').expect(200)).text)
    .querySelectorAll('.impact-chip[data-tag]')
    .map((a) => a.getAttribute('data-tag'))
    .filter(Boolean);
  assert.ok(ctx.tags.length >= 3, 'Our impact offers the areas of work’s tags');

  // Every public page the site links to (the content-coverage crawl), each example
  // project's page, and the Donate and Get involved pages.
  const routes = await publicRoutes(ROOT_DIR);
  const found = await discoverPages({
    routes,
    samples: {
      '/invite/:token': ['/invite/this-link-does-not-exist'],
      '/get-involved/universities/my/:token': [],
      '/unsubscribe/:token': ['/unsubscribe/this-link-does-not-exist'],
      '/our-work/:pillar': ['/our-work/education', '/our-work/basic-needs', '/our-work/job-creation'],
    },
    get: async (p) => {
      const res = await request.get(p);
      return { status: res.status, html: isHtml(res) && res.status === 200 ? res.text : null };
    },
  });
  ctx.pages = found.pages.filter((p) => p.status === 200).map((p) => p.path);
  for (const slug of [...ctx.exampleSlugs, ...REAL_SLUGS]) if (!ctx.pages.includes(`/projects/${slug}`)) ctx.pages.push(`/projects/${slug}`);
  for (const p of ['/', '/about', '/about/impact', '/about/accountability', '/get-involved', '/get-involved/donate', '/share']) assert.ok(ctx.pages.includes(p), `the crawl reaches ${p}`);
});

describe('labels off, then on: the same numbers, choices and facts', () => {
  for (const labels of [false, true]) {
    test(`labels ${labels ? 'on' : 'off'}: every check (i)-(iv) holds`, async () => {
      await store(LABELS, labels);
      const home = (await request.get('/').expect(200)).text;
      assert.equal(doc(home).querySelector('#story').hasAttribute('data-example-labels'), !labels, 'the switch is in effect');
      assert.deepEqual(await problems(), []);
    });
  }

  test('every public page reads the same numbers, social tags and tour data with the labels off and on; none offers an example project', async () => {
    await store(LABELS, false);
    const off = await crawl();
    await store(LABELS, true);
    const on = await crawl();
    assert.deepEqual(off.exampleOffers, [], 'labels off: no Help link or project choice names an example project');
    assert.deepEqual(on.exampleOffers, [], 'labels on: the same');
    // The 11 fixed pages, sign-in, the three Our work pages and the 18 project pages.
    assert.ok(Object.keys(off.facts).length >= 34, `the crawl reached the public pages (${Object.keys(off.facts).length})`);
    for (const path of Object.keys(off.facts)) assert.deepEqual(off.facts[path], on.facts[path], `${path}: the same numbers, tags and tour data`);
    // And the pages did change where a label is: the switch is not a no-op.
    const marked = (await request.get(`/projects/${ctx.exampleSlugs[0]}`).expect(200)).text;
    assert.match(marked, /badge--example/);
  });

  test('the public JSON, the quarterly facts and the flyers’ figures are byte for byte the same', async () => {
    const read = async () => ({
      results: (await request.get('/api/public/results').expect(200)).text,
      pins: (await request.get('/api/public/map-pins').expect(200)).text,
      facts: JSON.stringify(await collectFacts({ periodStart: ctx.quarter.start, periodEnd: ctx.quarter.end })),
      ai: JSON.stringify(await forAi({ periodStart: ctx.quarter.start, periodEnd: ctx.quarter.end })),
      figures: JSON.stringify(await keyFigures()),
    });
    await store(LABELS, false);
    const off = await read();
    await store(LABELS, true);
    assert.deepEqual(await read(), off);
  });

  test('About’s "About 115 people" is CMS text, the same either way', async () => {
    const sentence = async () => doc((await request.get('/about').expect(200)).text).querySelector('[data-cms-key="about.team.size"]')?.text.trim();
    await store(LABELS, false);
    const off = await sentence();
    await store(LABELS, true);
    assert.equal(await sentence(), off);
    assert.match(off, /^About \d+ people/);
  });
});

describe('(v) no sitemap; social tags and the share kit never present an example as SRCA’s', () => {
  test('there is no sitemap: /sitemap.xml is a 404 and robots.txt names none', async () => {
    for (const path of ['/sitemap.xml', '/sitemap', '/sitemap_index.xml']) {
      const res = await request.get(path);
      assert.equal(res.status, 404, `${path} is not served`);
    }
    const robots = (await request.get('/robots.txt').expect(200)).text;
    assert.doesNotMatch(robots, /^\s*sitemap\s*:/im);
  });

  for (const labels of [false, true]) {
    test(`labels ${labels ? 'on' : 'off'}: no page's social tags carry an example figure, and an example project's page shares the Share kit's link`, async () => {
      await store(LABELS, labels);
      const site = doc((await request.get('/').expect(200)).text);
      const shareOf = (d) => ({ link: d.querySelector('#share-link')?.getAttribute('value') ?? null, data: d.querySelector('[data-share-data]')?.text ?? null });
      const siteShare = shareOf(site);
      assert.ok(siteShare.link && siteShare.data, 'the footer carries the Share kit’s link and caption');
      for (const slug of ctx.exampleSlugs) {
        const d = doc((await request.get(`/projects/${slug}`).expect(200)).text);
        const tags = d
          .querySelectorAll('meta')
          .filter((m) => /^(og:|twitter:)/.test(m.getAttribute('property') ?? m.getAttribute('name') ?? '') || m.getAttribute('name') === 'description')
          .filter((m) => !/image|url/.test(m.getAttribute('property') ?? m.getAttribute('name')))
          .map((m) => m.getAttribute('content'));
        assert.ok(tags.length >= 4, `${slug}: title and description tags`);
        // The project's name, its area and "a project of SRCA" (project.meta.*): no number at all.
        for (const t of tags) assert.doesNotMatch(t, /\d/, `${slug}: "${t}" states no number`);
        assert.deepEqual(shareOf(d), siteShare, `${slug}: the footer shares the Share kit's link and caption, not the page`);
        assert.ok(!(siteShare.link ?? '').includes(slug));
      }
      // No page's title or description tags carry a figure an example project shows.
      const exampleFigures = new Set();
      for (const slug of ctx.exampleSlugs) {
        for (const n of doc((await request.get(`/projects/${slug}`).expect(200)).text).querySelectorAll('.figure__number')) exampleFigures.add(n.text.trim());
      }
      assert.ok(exampleFigures.size > 0, 'the example projects show figures of their own');
      for (const path of ctx.pages) {
        for (const html of await readAll(path)) {
          const said = pageFacts(html).tags.filter((t) => !/^(og:image|og:url|twitter:image)/.test(t));
          for (const t of said) for (const n of t.match(/\d[\d,.]*\d|\d/g) ?? []) assert.ok(!exampleFigures.has(n), `${path}: "${t}" carries ${n}, an example project's figure`);
        }
      }
      // The flyers are made from the three figures (keyFigures, real-only, checked above)
      // and never from an example picture.
      const offered = await flyerPhotoChoices({ limit: 500 });
      if (offered.length) {
        const examples = await db('media').whereIn('id', offered.map((m) => m.id)).where({ is_example: true }).pluck('id');
        assert.deepEqual(examples, []);
      }
    });
  }
});

// The checks above are not vacuous: each mistake below is one way an example could come
// to count, and the list says which checks report it. Every change is put back.
describe('the checks catch an example that counts', () => {
  before(() => store(LABELS, false));

  test('the count line check reports a number of projects on Our impact: the old line, and any other', () => {
    const page = (path, body) => Object.assign(doc(`<!doctype html><html><head><title>Our impact</title></head><body>${body}</body></html>`), { path });
    const line = (text) => `<p class="impact-projects__count">${text}</p>`;
    // What Our impact said before DECISIONS §155, with this file's 18 cards.
    const before155 = countLineProblems([page('/about/impact', line('Showing 1 to 12 of 18 projects')), page('/about/impact?page=2', line('Showing 13 to 18 of 18 projects'))]);
    assert.ok(before155.some((p) => p.includes('"18 projects"')), before155.join('\n'));
    assert.ok(before155.some((p) => p.includes('should say "Page 1 of 2"')), before155.join('\n'));
    for (const [pages, what] of [
      [[page('/about/impact?tag=education', line('Projects shown: 8'))], 'Projects shown'],
      [[page('/about/impact?tag=education', `${line('Showing project 8 of 8')}`)], 'Showing project 8'],
      [[page('/about/impact', `${line('Page 1 of 2')}<p>16 example projects are shown.</p>`), page('/about/impact?page=2', line('Page 2 of 2'))], '16 example projects'],
      [[page('/about/impact', `${line('Page 1 of 2')}<nav aria-label="24 projects"></nav>`), page('/about/impact?page=2', line('Page 2 of 2'))], '24 projects'],
      [[page('/about/impact', line('Page 2 of 2')), page('/about/impact?page=2', line('Page 1 of 2'))], 'should say "Page 1 of 2"'],
    ]) {
      const found = countLineProblems(pages);
      assert.ok(found.some((p) => p.includes(what)), `${what}: ${found.join('\n') || 'nothing reported'}`);
    }
    // And what the line says now is not reported.
    assert.deepEqual(countLineProblems([page('/about/impact', line('Page 1 of 2')), page('/about/impact?page=2', line('Page 2 of 2'))]), []);
    assert.deepEqual(countLineProblems([page('/about/impact?tag=education', '<div class="impact-projects"></div>')]), []);
  });

  test('an example project counted as SRCA’s (its project and entries no longer marked): the totals, figures, offers, map and quarterly checks report it', async () => {
    // Phase 10's Choiseul Bay wash stations: a stop with approved wash station entries.
    const slug = 'hand-washing-stations-choiseul-bay';
    const project = await db('projects').where({ slug }).first('id');
    const entries = await db('field_reports').where({ project_id: project.id, is_example: true }).pluck('id');
    try {
      await db('field_reports').whereIn('id', entries).update({ is_example: false });
      await db('projects').where({ id: project.id }).update({ is_example: false });
      const found = await problems();
      const kinds = new Set(found.map((p) => p.split(':')[0]));
      // Its pin is still an example row, so it leaves the tour (an example row of a real
      // project is hidden) and with it Donate's featured list; the forms' list offers it.
      for (const kind of ['totals', 'figures', 'offers', 'map', 'quarterly']) assert.ok(kinds.has(kind), `the ${kind} check reports it:\n${found.join('\n')}`);
    } finally {
      await db('projects').where({ id: project.id }).update({ is_example: true });
      await db('field_reports').whereIn('id', entries).update({ is_example: true });
    }
    assert.deepEqual(await problems(), [], 'put back');
  });

  test('SRCA’s real figure marked as an example: the totals, figures, list, offers, map and quarterly checks report it', async () => {
    const real = REAL[0];
    try {
      await db('projects').where({ id: real.id }).update({ is_example: true });
      ctx.exampleSlugs.push(real.slug);
      const found = await problems();
      const kinds = new Set(found.map((p) => p.split(':')[0]));
      for (const kind of ['totals', 'figures', 'offers', 'map', 'quarterly', 'list']) assert.ok(kinds.has(kind), `the ${kind} check reports it:\n${found.join('\n')}`);
      assert.ok(found.some((p) => /wash_stations_built/.test(p)), 'the 12 wash stations leave the totals');
    } finally {
      ctx.exampleSlugs.pop();
      await db('projects').where({ id: real.id }).update({ is_example: false });
    }
    assert.deepEqual(await problems(), [], 'put back');
  });

  test('show_example_data on (local seeds only, the known caveat): Donate and the forms offer examples and the totals count them', async () => {
    try {
      await store('show_example_data', true);
      const found = await problems();
      assert.ok(found.some((p) => p.startsWith('offers: Donate offers')), `Donate's featured list includes examples:\n${found.join('\n')}`);
      assert.ok(found.some((p) => p.startsWith('offers: Get involved')), 'so does the forms’ project list');
      assert.ok(found.some((p) => p.startsWith('offers: the tour offers help')), 'and the tour’s "Help with this project"');
      assert.ok(found.some((p) => p.startsWith('totals:')), 'the totals include example entries');
      assert.ok(found.some((p) => p.startsWith('figures:')), 'and so do the three figures');
    } finally {
      await store('show_example_data', false);
    }
    assert.deepEqual(await problems(), [], 'put back');
  });
});
