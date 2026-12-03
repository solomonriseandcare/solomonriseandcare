// The phase 4 public pages (§6.3): Home's non-tour sections, About, Accountability,
// Contact, Get involved, Donate, the University project board, Privacy and
// Accessibility. Each renders its sections from the CMS and data only
// (§8.1); the "Give online" button appears only for an https link (§6.3, §2.4); About's
// board and partners sections are left out while empty (DECISIONS §48); every image the
// registry ships under /img is a real file; dynamic records (pins, partners, documents) follow
// the show_example_data setting (§2.3); and the Privacy and Accessibility texts stay
// in step with the drafts in docs/ (§6.3, §20).
//
// Runs on the demo seed, so Home has example results and the six example projects with
// approved entries that pins can feature.
//
// Set-up: createTestApp with db/seed-demo.sql loaded on top of the normal seed, then
// syncRegistry() as server.js runs at boot, so every CMS list has its starting items.
// Pages are fetched anonymously (or with a signedInCookie for editor views) and parsed
// with node-html-parser. Tests that change shared rows (pins, list items, the Give
// online link, documents) undo their change in t.after or a finally block, because
// the whole file shares one database.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR } = await import('../../src/config.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
const { syncRegistry, addListItem, clearCache } = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');

// Content blocks are versioned (src/services/versions.js): the public page reads the
// published version, so a test must publish, not just write the row.
/** Publish a block's new value as the editor would (save a draft, then publish). */
async function publishBlock(key, textValue) {
  const row = await db('content_blocks').where({ key }).first('id');
  await versions.saveDraft('content_block', row.id, { textValue }, {});
  await versions.publish('content_block', row.id, {});
  clearCache();
}

// As server.js does at boot: lists get their starting items (ways to give, cards, FAQs).
await syncRegistry();

// The pages this phase added; the first test walks all of them.
const PAGES = [
  '/',
  '/about',
  '/about/accountability',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/universities',
  '/privacy',
  '/accessibility',
];

const page = async (path, opts = {}) => {
  const req = request.get(path);
  if (opts.cookie) req.set('Cookie', opts.cookie);
  const res = await req.expect(200);
  return parse(res.text, { comment: false });
};
const main = (doc) => doc.querySelector('main');
const byKey = (root, key) => root.querySelector(`[data-cms-key="${key}"]`);

// The §8.1 rule as a test: walk the DOM and collect any visible text that is not
// inside an element marked data-cms-key (editable words) or data-cms-source (a data
// record). An empty list means every word on the page can be edited or traced.
/** Visible text outside any element marked as CMS content or dynamic data (§8.1). */
function unmarkedText(root) {
  const found = [];
  const walk = (node, marked) => {
    if (node.nodeType === 3) {
      if (!marked && node.text.trim()) found.push(node.text.trim());
      return;
    }
    const tag = node.rawTagName?.toLowerCase();
    if (tag === 'script' || tag === 'template') return;
    const here = marked || (node.attributes && ('data-cms-key' in node.attributes || 'data-cms-source' in node.attributes));
    for (const child of node.childNodes) walk(child, here);
  };
  walk(root, false);
  return found;
}

async function setShowExamples(on) {
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(on) });
  clearSettingsCache();
}

describe('every phase 4 page renders from the CMS and data only (§6.3, §8.1)', () => {
  test('each page answers 200 with no visible text outside a CMS block or data record', async () => {
    for (const path of PAGES) {
      const doc = await page(path);
      assert.ok(main(doc).querySelector('h1'), `${path}: heading`);
      assert.deepEqual(unmarkedText(main(doc)), [], `${path}: text outside the CMS`);
    }
  });

  test('Home: the hero carries the mission line and the scroll line, no buttons; the tour ends with "See all projects"', async () => {
    const m = main(await page('/'));
    assert.equal(byKey(m, 'home.hero.intro').text, REGISTRY_BY_KEY.get('home.hero.intro').default);
    assert.equal(m.querySelector('#hero a'), null, 'no pillar buttons in the hero');
    assert.equal(m.querySelector('#lede').text.trim(), 'Scroll through featured projects.');
    assert.equal(byKey(m, 'home.outro.see_projects').getAttribute('href'), '/about/impact#our-work');
    assert.equal(m.querySelector('#featured'), null, 'no Featured projects list');
    // The two headline words keep the ids the phase 5 tour animates.
    assert.ok(m.querySelector('h1 #w1[data-cms-key="home.hero.title_word_1"]'));
    assert.ok(m.querySelector('h1 #w2[data-cms-key="home.hero.title_word_2"]'));
  });

  // The Home map draws two layers: tour stops (pins-data, the animated tour) and
  // plain dots for every other published, located project (project-dots). A dot carries
  // only its id, name and public point: never the exact GPS.
  test('Home: every published project that is not a tour stop is a dot on the map', async (t) => {
    // Every demo project is a tour stop, so one pin is set aside (withdrawn) for the test.
    const pin = await db('map_pins').where({ status: 'published' }).whereNull('deleted_at').orderBy('id').first('id', 'project_id');
    await db('map_pins').where({ id: pin.id }).update({ status: 'withdrawn' });
    t.after(() => db('map_pins').where({ id: pin.id }).update({ status: 'published' }));
    const doc = await page('/');
    const dots = JSON.parse(doc.querySelector('#project-dots').text);
    const pins = JSON.parse(doc.querySelector('#pins-data').text).features.map((f) => f.properties.projectSlug);
    const located = await db('projects').where({ is_published: true }).whereNotNull('public_lat').whereNotNull('public_lon')
      .modify((q) => { if (!pins.length) return; q.whereNotIn('slug', pins); }).pluck('id');
    assert.ok(dots.some((d) => d.id === pin.project_id), 'the project whose pin was withdrawn is a dot');
    for (const d of dots) {
      assert.ok(located.includes(d.id), `${d.name}: a published project with a location, not a tour stop`);
      // isExample lets tour.js badge an example project's dot (sweep 2026-12-02, §2.3, D7).
      assert.deepEqual(Object.keys(d).sort(), ['id', 'isExample', 'lat', 'lon', 'name'], 'its name, point and example flag only');
      assert.equal(typeof d.isExample, 'boolean');
    }
    assert.ok(doc.querySelector('#stage #dots[aria-hidden="true"]'), 'the dots layer is decoration for screen readers');
  });

  test('Home: the three headline figures and a link to Our impact', async () => {
    const m = main(await page('/'));
    const figures = m.querySelectorAll('#results .impact-figure');
    assert.deepEqual(
      figures.map((f) => f.querySelector('.impact-figure__label').text),
      ['Children kept in school', 'Wash stations built for families', 'Local jobs created'],
    );
    // One figure per area, the same three as Our impact's header.
    const impact = parse((await request.get('/about/impact').expect(200)).text);
    const numbers = (doc) => doc.querySelectorAll('.impact-figure').map((f) => f.querySelector('.impact-figure__number').text);
    assert.deepEqual(numbers(m), numbers(impact), 'the same numbers as Our impact');
    // The demo data approves the three numbers and has example entries behind each
    // (db/seed-demo.sql phases 9 and 10, final sweep R-7 and R39), so none reads 0.
    assert.deepEqual(numbers(m).map((n) => n.trim()), ['317', '36', '39']);
    assert.equal(m.querySelector('#results [data-cms-key="home.results.more_link"]').getAttribute('href'), '/about/impact');
  });

  test('About: mission, what we do and values, the founders with photos, organization details', async () => {
    const m = main(await page('/about'));
    assert.ok(byKey(m, 'about.mission.body').text.startsWith('Solomon Rise & Care Association (SRCA) is a nonprofit charitable association'));
    assert.ok(byKey(m, 'about.history.body')?.hasAttribute('data-cms-placeholder'), 'about.history.body is an honest placeholder (§8.8)');
    assert.equal(byKey(m, 'about.legal.body'), null, 'legal status is on Accountability');
    assert.match(byKey(m, 'about.mission.work_body').text, /Education School fees from nursery to Form 7/);
    assert.match(byKey(m, 'about.mission.values_body').text, /Faith in action Every effort/);
    const founders = m.querySelectorAll('.founder');
    assert.deepEqual(founders.map((f) => f.querySelector('.founder__name').text), ['Corey Lindley', 'Janis Lindley']);
    // The committed photos carry their file's ?v= hash, as every registry /img/ file does (§16).
    const srcs = founders.map((f) => f.querySelector('img.founder__photo').getAttribute('src'));
    assert.deepEqual(srcs.map((src) => src.replace(/\?v=[0-9a-f]{10}$/, '')), ['/img/about/corey-lindley.jpg', '/img/about/janis-lindley.jpg']);
    for (const src of srcs) assert.match(src, /\?v=[0-9a-f]{10}$/, `${src}: versioned`);
    assert.match(byKey(m, 'about.history.photo').getAttribute('src'), /^\/img\/about\/corey-and-janis\.jpg\?v=[0-9a-f]{10}$/);
    assert.equal(m.querySelector('#about-board-heading'), null, 'no board section while the list is empty');
    assert.equal(byKey(m, 'about.team.size').text, 'About 115 people work with SRCA.');
    // Organization details: the team, then SRCA's contact details (Contact's block and
    // the footer's email), one card each.
    const facts = m.querySelector('.about-facts');
    assert.ok(byKey(facts, 'contact.details.body'), 'the contact details are in Organization details');
    assert.ok(facts.querySelector('a[href="mailto:contact@solomonriseandcare.org"]'), 'with the email');
    assert.doesNotMatch(m.text, /Based in/, 'the contact details replace "Based in" (its blocks are gone, LC-1)');
    // The page's outline with nothing listed yet: one h1, an h2 per section, What we do
    // and Our values as h3 under Our mission, and each founder's name as an h3 under Our
    // founders. Board and leadership and Current partners are left out while empty
    // (DECISIONS §48), and no level is skipped.
    assert.deepEqual(
      m.querySelectorAll('h1, h2, h3, h4, h5, h6').map((h) => `${h.tagName.toLowerCase()} ${h.text.trim()}`),
      ['h1 About SRCA', 'h2 Our mission', 'h3 What we do', 'h3 Our values', 'h2 Our history', 'h2 Our founders', 'h3 Corey Lindley', 'h3 Janis Lindley', 'h2 Organization details', 'h3 Our team', 'h3 Contact details'],
    );
  });

  test('every image the registry ships under /img is a file in public/, the About photos included', () => {
    const images = [...REGISTRY_BY_KEY.values()].filter((b) => b.type === 'image' && String(b.default?.src ?? '').startsWith('/img/'));
    for (const key of ['about.history.photo', 'about.founders.corey.photo', 'about.founders.janis.photo']) {
      assert.ok(images.some((b) => b.key === key), `${key} ships a picture under /img`);
    }
    for (const b of images) {
      assert.ok(existsSync(join(ROOT_DIR, 'public', b.default.src)), `${b.key}: public${b.default.src} exists`);
    }
  });

  test('Contact is a plain message form: nothing about money, areas or the kind of inquiry', async () => {
    const form = main(await page('/contact')).querySelector('#message-form form');
    assert.equal(form.querySelector('input[name="form_mode"]').getAttribute('value'), 'contact');
    assert.equal(form.querySelector('input[name="type"]').getAttribute('type'), 'hidden', 'no choice of inquiry kind');
    assert.equal(form.querySelector('input[name="type"]').getAttribute('value'), 'other');
    const asked = form.querySelectorAll('input:not([type="hidden"]), select, textarea').map((el) => el.getAttribute('name'));
    // The honeypot (§15) is off screen; people never see it.
    assert.deepEqual(asked.filter((n) => n !== 'website'), ['name', 'email', 'phone', 'country', 'state', 'message', 'consent']);
    for (const key of ['forms.inquiry.giving_range', 'forms.inquiry.pillars', 'forms.inquiry.support', 'forms.inquiry.organization', 'forms.inquiry.newsletter', 'forms.inquiry.type_label']) {
      assert.equal(byKey(form, key), null, `${key} is not on Contact`);
    }
  });

  test('Donate ends at the shared form preset to Individual donor; the University project board has no form', async () => {
    assert.equal(main(await page('/get-involved/universities')).querySelector('#inquiry-form'), null, 'no partnership form on the board');
    const expected = {
      '/get-involved/donate': 'donor',
    };
    for (const [path, type] of Object.entries(expected)) {
      const m = main(await page(path));
      const form = m.querySelector('#message-form form');
      assert.ok(form, `${path}: the form sits in #message-form`);
      assert.equal(form.querySelector('input[name="type"][checked]')?.getAttribute('value'), type, `${path}: preset`);
      assert.equal(form.querySelector('input[name="source_page"]').getAttribute('value'), path, `${path}: source page`);
    }
  });

  test('Get involved: the shared form, every kind in a drop-down and none chosen', async () => {
    const m = main(await page('/get-involved'));
    assert.equal(m.querySelector('.card-list'), null, 'no "Ways to get involved" cards');
    const form = m.querySelector('#message-form form');
    assert.equal(form.querySelector('input[name="form_mode"]').getAttribute('value'), 'open');
    assert.equal(form.querySelector('details[data-type-picker]'), null, 'not hidden behind "Change"');
    assert.match(byKey(m, 'get_involved.form.intro').text, /individual donor.*volunteer or mentor.*Choose the option that best describes you/s, 'a short introduction above the form');
    const select = form.querySelector('select#inq-type[name="type"]');
    assert.ok(select, 'a drop-down, like the country list');
    assert.equal(form.querySelector('input[name="type"]'), null, 'no buttons');
    assert.equal(form.querySelector(`label[for="inq-type"]`).text.trim().startsWith("I'm getting in touch as:"), true);
    const options = select.querySelectorAll('option');
    assert.deepEqual(options.map((o) => o.getAttribute('value')), ['', 'donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor']);
    assert.deepEqual(options.slice(0, 2).map((o) => o.text.trim()), ['Choose one', 'Individual donor']);
    assert.equal(select.querySelector('option[selected]'), null, 'none chosen');
    // ?type= still picks one (a project's "Help with this project" adds ?project=).
    const picked = main(await page('/get-involved?type=volunteer_mentor'));
    assert.equal(picked.querySelector('#message-form select#inq-type option[selected]').getAttribute('value'), 'volunteer_mentor');
    // "Help with this project" (?project=) picks the project and ticks its area of interest.
    // The form offers only real, live, published projects (D7, R10): use one, made for the
    // test when the seed has none (the demo seed's projects are all examples).
    let project = await db('projects as p').join('focus_areas as fa', 'fa.id', 'p.focus_area_id').join('pillars as pl', 'pl.id', 'fa.pillar_id')
      .where({ 'p.is_published': true, 'p.is_example': false, 'p.is_draft': false }).whereNull('p.deleted_at').orderBy('p.id').first('p.slug', 'pl.key');
    if (!project) {
      const [base] = await db('projects').orderBy('id').limit(1).select('project_type_id', 'focus_area_id', 'province_id', 'area_label', 'start_date');
      const [made] = await db('projects').insert({ ...base, slug: 'public-pages-real', name: 'Public pages real project', is_published: true, is_example: false }).returning(['slug', 'focus_area_id']);
      const { key } = await db('focus_areas as fa').join('pillars as pl', 'pl.id', 'fa.pillar_id').where('fa.id', made.focus_area_id).first('pl.key');
      project = { slug: made.slug, key };
    }
    const helped = main(await page(`/get-involved?project=${project.slug}`));
    assert.equal(helped.querySelector(`#inq-project option[value="${project.slug}"]`).hasAttribute('selected'), true);
    assert.deepEqual(helped.querySelectorAll('input[name="pillars"][checked]').map((i) => i.getAttribute('value')), [project.key]);
    assert.equal(form.querySelectorAll('input[name="pillars"][checked]').length, 0, 'nothing ticked without a project');
  });

  test('Donate: a featured project or where it is needed most, the ways to give as buttons, then the details', async () => {
    const m = main(await page('/get-involved/donate'));
    assert.equal(m.querySelector('[data-cms-key="donate.why.heading"]'), null, 'no "Why give"');
    const form = m.querySelector('#message-form form');
    assert.equal(form.querySelector('input[name="form_mode"]').getAttribute('value'), 'donate');

    // Step 1: the projects featured on the home map, then "Where it's needed most".
    const featured = await db('projects as p')
      .join('map_pins as mp', 'mp.project_id', 'p.id')
      .join('v_project_progress as pg', 'pg.project_id', 'p.id')
      .where({ 'p.is_published': true, 'mp.status': 'published' })
      .whereNull('mp.deleted_at')
      .andWhere('pg.public_approved_report_count', '>', 0)
      .orderBy('mp.tour_order')
      .pluck('p.slug');
    assert.ok(featured.length > 0, 'the demo seed features projects');
    const projects = form.querySelectorAll('#inq-project input[name="project"]').map((i) => i.getAttribute('value'));
    assert.deepEqual(projects.slice(0, -1).sort(), [...featured].sort());
    // In alphabetical order of their names (user request, 2026-12-01).
    const names = form.querySelectorAll('#inq-project .choice--project:not(.choice--general) .choice__title').map((el) => el.text.trim());
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    assert.equal(projects.at(-1), '_general');
    assert.equal(byKey(form, 'donate.form.needed_most').text, 'Where it’s needed most');

    // Step 2: the ways to give, as buttons a donor can tick several of, with no amounts.
    const ways = form.querySelectorAll('#inq-ways input[type="checkbox"][name="ways"]');
    assert.equal(ways.length, 4);
    assert.deepEqual(form.querySelectorAll('#inq-ways .choice__title').map((el) => el.text), ['One-time gift', 'Monthly support', 'Sponsor a project', 'In-kind or skills']);
    assert.doesNotMatch(form.querySelector('#inq-ways').text, /[$\d]/, 'no amounts (§6.3)');

    // Step 3: the details, without the areas and support boxes the steps answer.
    assert.ok(form.querySelector('#inq-name'));
    assert.equal(form.querySelector('#inq-pillars'), null);
    assert.equal(form.querySelector('#inq-support'), null);
    assert.equal(
      byKey(m, 'donate.note.body').text,
      'We don’t take payments on this website. Tell us how you’d like to help, and our team will reply with giving options.',
    );
  });

  test('no Donate copy promises tax deductibility (client guidance)', async () => {
    for (const path of PAGES.filter((p) => p.startsWith('/get-involved/donate'))) {
      const text = main(await page(path)).text;
      assert.doesNotMatch(text, /deductib|tax[- ]exempt|501\s*\(?c\)?/i, path);
    }
  });

  test('Privacy and Accessibility are marked "Draft for SRCA review"', async () => {
    for (const [path, key] of [
      ['/privacy', 'privacy.draft_notice'],
      ['/accessibility', 'accessibility.draft_notice'],
    ]) {
      assert.equal(byKey(main(await page(path)), key).text, 'Draft for SRCA review');
    }
  });

  // The policy must name every cookie the site can set, no more and no fewer. The test
  // gathers cookies from real responses (visitors, sign-in, staff, field) and from
  // every document.cookie write in public/ scripts, then compares with the list.
  test('the privacy policy lists exactly the cookies the website sets (§14)', async () => {
    const body = byKey(main(await page('/privacy')), 'privacy.body');
    const listed = body.querySelectorAll('ul > li > strong:first-child').map((el) => el.text.trim());
    assert.deepEqual(listed, ['srca.csrf', 'srca.sid', 'srca_motion'], 'the cookie list, in order');
    assert.match(body.text, /up to three cookies/);

    // Every cookie a response sets (visitors, a form page, the sign-in page, staff and
    // field staff signed in), by its name without the live site's __Host- prefix …
    const set = new Set();
    const collect = (res) => {
      for (const c of res.headers['set-cookie'] ?? []) set.add(c.split('=')[0].replace(/^__Host-/, ''));
    };
    for (const path of [...PAGES, '/login']) collect(await request.get(path).ok(() => true));
    const staff = (await signedInCookie(['admin'])).cookie;
    for (const path of ['/admin', '/about']) collect(await request.get(path).set('Cookie', staff).ok(() => true));
    const field = (await signedInCookie(['field'])).cookie;
    collect(await request.get('/field/').set('Cookie', field).ok(() => true));
    // … and every cookie a browser script writes (document.cookie = "name=…").
    const scripts = readdirSync(join(ROOT_DIR, 'public'), { recursive: true }).filter((f) => String(f).endsWith('.js'));
    for (const file of scripts) {
      const src = readFileSync(join(ROOT_DIR, 'public', String(file)), 'utf8');
      for (const m of src.matchAll(/document\.cookie\s*=\s*[`'"]([\w.-]+)=/g)) set.add(m[1]);
    }
    assert.deepEqual([...set].sort(), [...listed].sort(), 'the cookies set are the cookies listed');
  });

  test('in the editor, placeholders carry the "Needs SRCA content" badge', async () => {
    const { cookie } = await signedInCookie(['editor']);
    const m = main(await page('/about?edit=1', { cookie }));
    assert.ok(byKey(m, 'about.history.body').querySelector('.cms-badge--placeholder'));
  });
});

describe('top bar logo (§6.5, final polish D12)', () => {
  test('the full white logo, named by its alt text, and the file exists', async () => {
    const doc = await page('/about');
    const logo = doc.querySelector('header .site-top__logo');
    const img = logo.querySelector('img.site-top__full');
    assert.ok(img, 'the full logo (brand guide: "use the full logo in the header")');
    assert.equal(img.getAttribute('alt'), 'Solomon Rise & Care Association', 'the link’s name');
    assert.equal(img.getAttribute('width'), '596', 'the SVG is 596 × 170 since the wordmark is outlined from Noto Sans');
    assert.equal(img.getAttribute('height'), '170');
    const src = img.getAttribute('src').replace(/\?v=[0-9a-f]+$/, '');
    assert.equal(src, '/brand/v1/logo-full-white.svg');
    assert.ok(existsSync(join(ROOT_DIR, 'public', src)), `${src} is served`);
    assert.equal(logo.text.trim(), '', 'no second copy of the name');
  });
});

describe('the "Give online" button (§6.3, §2.4)', () => {
  // A Donate page block holds the link. Only an https address shows the button, so a
  // javascript: or protocol-relative value that reached the table some other way can
  // never become a live link.
  const giveOnline = async (opts) => main(await page('/get-involved/donate', opts)).querySelector('.giving-note a.button');

  // A Donate page block now (brief §2.4, §3): empty = no button.
  test('appears only while the Donate page block holds an https address, opening it with rel="noopener"', async (t) => {
    t.after(() => publishBlock('donate.give_online.link', ''));
    assert.equal(await giveOnline(), null, 'hidden by default');
    const { cookie } = await signedInCookie(['editor']);
    const stand = main(await page('/get-involved/donate?edit=1', { cookie })).querySelector('.giving-note .cms-badge--hidden');
    assert.ok(stand, 'the editor shows where the hidden button is, so its words stay editable');

    await publishBlock('donate.give_online.link', 'https://give.example.org/srca');
    const a = await giveOnline();
    assert.equal(a.getAttribute('href'), 'https://give.example.org/srca');
    assert.equal(a.getAttribute('rel'), 'noopener');
    assert.ok(a.querySelector('svg.icon-external[aria-hidden="true"]'), 'external-link icon');
    assert.ok(a.querySelector('[data-cms-key="donate.give_online.external_hint"].sr-only'), 'screen readers hear it leaves the site');
    assert.equal(a.querySelector('[data-cms-key="donate.give_online.label"]').text, 'Give online');

    // A value that reached the table another way is still never shown.
    for (const bad of ['http://give.example.org', 'javascript:alert(1)', '//give.example.org', 'not a link']) {
      await publishBlock('donate.give_online.link', bad);
      assert.equal(await giveOnline(), null, `hidden for ${bad}`);
    }
  });
});

// About's board list is a CMS list: the section stays out for visitors while it has
// no published member (DECISIONS §48), but stays visible in the editor so the words
// remain editable.
describe('board and leadership (About, §6.3)', () => {
  test('left out for visitors while empty (shown in the editor), then its heading and each published member', async (t) => {
    assert.equal(main(await page('/about')).querySelector('#about-board-heading'), null, 'no section while the list is empty');
    const { cookie } = await signedInCookie(['editor']);
    const edit = main(await page('/about?edit=1', { cookie }));
    assert.ok(edit.querySelector('#about-board-heading'), 'the editor still shows the section');
    assert.ok(byKey(edit, 'about.board.empty'), 'with its sentence, so its words stay editable');

    const item = await addListItem('about.board.members', { values: { name: 'Example Board Member', role: 'Board chair' }, status: 'published' });
    t.after(async () => {
      await db('content_blocks').where('key', 'like', `${item.key}.%`).del();
      await db('content_list_items').where({ id: item.id }).del();
      clearCache();
    });

    const m = main(await page('/about'));
    const section = m.querySelector('section[aria-labelledby="about-board-heading"]');
    assert.ok(section, 'the section appears once it has a published member');
    assert.equal(section.querySelector('h2#about-board-heading').text, 'Board and leadership');
    assert.deepEqual(
      section.querySelectorAll('.person').map((p) => [p.querySelector('h3.person__name').text, p.querySelector('.person__role').text]),
      [['Example Board Member', 'Board chair']],
    );
    assert.equal(byKey(section, 'about.board.empty'), null, 'the empty-list sentence is not shown');
    assert.deepEqual(
      m.querySelectorAll('h2').map((h) => h.text.trim()),
      ['Our mission', 'Our history', 'Our founders', 'Board and leadership', 'Organization details'],
      'between Our founders and Organization details',
    );
  });
});

describe('current partners (About, §6.3)', () => {
  // About's own list (brief §2.4, §3), no longer the CRM.
  test('no section until a partner is published, then its name, logo and link', async (t) => {
    let m = main(await page('/about'));
    assert.equal(m.querySelector('#about-partners-heading'), null, 'no partners section while none is listed');
    assert.equal(m.querySelectorAll('.partner').length, 0);

    const alpha = await addListItem('about.partners.items', { values: { name: 'Partner Alpha', website: 'https://alpha.example.org' }, status: 'published' });
    const plain = await addListItem('about.partners.items', { values: { name: 'Partner Beta' }, status: 'published' });
    const draft = await addListItem('about.partners.items', { values: { name: 'Not Yet Published' }, status: 'draft' });
    t.after(async () => {
      for (const it of [alpha, plain, draft]) {
        await db('content_blocks').where('key', 'like', `${it.key}.%`).del();
        await db('content_list_items').where({ id: it.id }).del();
      }
      clearCache();
    });
    clearCache();
    m = main(await page('/about'));
    assert.equal(byKey(m, 'about.partners.empty'), null, 'the sentence goes once a partner is listed');
    const names = m.querySelectorAll('.partner .partner__name').map((el) => el.childNodes[0].text);
    assert.deepEqual(names, ['Partner Alpha', 'Partner Beta'], 'published partners, in list order; drafts stay out');
    const link = m.querySelector('.partner a.partner__name');
    assert.equal(link.getAttribute('href'), 'https://alpha.example.org');
    assert.equal(link.getAttribute('rel'), 'noopener');
    assert.ok(byKey(link, 'global.external_link_hint'), 'screen readers hear it leaves the site');
    assert.ok(byKey(m, `${plain.key}.name`), 'a partner with no website is its name, as CMS text');
  });
});

describe('reports and documents (Accountability, §6.3)', () => {
  test('every published document, the latest annual report first; example files follow the setting', async (t) => {
    const pdf = (n, isExample = false) => ({
      kind: 'document',
      mime_type: 'application/pdf',
      byte_size: 1000 + n,
      sha256: createHash('sha256').update(`public-pages-doc-${n}`).digest('hex'),
      review_status: 'approved',
      is_example: isExample,
    });
    const media = await db('media').insert([pdf(1), pdf(2), pdf(3), pdf(4, true)]).returning('id');
    const now = new Date();
    const docs = await db('public_documents')
      .insert([
        { title: '2026 annual report', category: 'annual_report', media_id: media[0].id, period_label: '2026', is_published: true, published_at: now },
        { title: 'Board charter', category: 'governance', media_id: media[1].id, is_published: true, published_at: now },
        { title: 'Unpublished draft', category: 'annual_report', media_id: media[2].id, is_published: false },
        { title: 'Example policy', category: 'policy', media_id: media[3].id, is_published: true, published_at: now },
      ])
      .returning('id');
    t.after(async () => {
      await db('public_documents').whereIn('id', docs.map((d) => d.id)).del();
      await db('media').whereIn('id', media.map((x) => x.id)).del();
    });

    // DECISIONS §151 (amending §138): Accountability's Reports and documents section is the
    // full list, by kind, with the latest annual report first (the grouped list's rules
    // are tests/api/reports-documents.test.js Accept 7); there is no separate page.
    let m = main(await page('/about/accountability'));
    assert.equal(byKey(m, 'accountability.documents.empty_note'), null);
    const featured = m.querySelectorAll('.reports-latest [data-cms-source^="document:"]');
    assert.equal(featured.length, 1, 'the latest annual report, featured');
    assert.equal(featured[0].getAttribute('data-cms-source'), `document:${docs[0].id}`);
    assert.equal(featured[0].querySelector('a').getAttribute('href'), `/media/${media[0].id}`);
    assert.ok(featured[0].text.includes('2026'), 'period label');
    const listed = m.querySelectorAll('.reports-section [data-cms-source^="document:"]').map((el) => el.getAttribute('data-cms-source'));
    assert.deepEqual(listed, [`document:${docs[0].id}`, `document:${docs[1].id}`, `document:${docs[3].id}`], 'every published one, in the kinds’ order');
    assert.equal(m.querySelector('a[href^="/about/reports"]'), null, 'no link to a separate page');
    assert.ok(!m.text.includes('Unpublished draft'));

    await setShowExamples(false);
    try {
      m = main(await page('/about/accountability'));
      assert.ok(!m.text.includes('Example policy'), 'example document hidden by the setting');
    } finally {
      await setShowExamples(true);
    }
  });

  test('with nothing published, the empty-state sentence shows, with a link to Contact', async () => {
    const m = main(await page('/about/accountability'));
    const note = byKey(m, 'accountability.documents.empty_note');
    assert.ok(note);
    assert.deepEqual(note.querySelectorAll('a').map((a) => [a.text, a.getAttribute('href')]), [['contact us', '/contact']]);
  });

  test('legal status opens the Accountability page', async () => {
    const m = main(await page('/about/accountability'));
    const first = m.querySelector('section:not(.page-hero) h2');
    assert.equal(first.getAttribute('id'), 'accountability-legal-heading');
    assert.ok(byKey(m, 'about.legal.body'));
  });
});

test('the old Our businesses list sends visitors to the projects on Our impact', async () => {
  const res = await request.get('/our-businesses').expect(302);
  assert.equal(res.headers.location, '/about/impact#our-work');
});

// The Home tour reads published map pins. Pins are versioned like other content, so
// addPin writes a published version, as the pin editor does.
describe('Home: featured projects and results follow the pins and the setting (§6.3, §7.10)', () => {
  // The demo seed publishes the six §7.14 example pins, one per project (a project has
  // at most one live pin). They are set aside here, as removed pins, so these tests
  // start from an empty map and can feature those projects themselves; put back after.
  let seededPins = [];
  before(async () => {
    seededPins = await db('map_pins').whereNull('deleted_at').pluck('id');
    await db('map_pins').whereIn('id', seededPins).update({ deleted_at: new Date() });
  });
  after(async () => {
    await db('map_pins').whereIn('id', seededPins).update({ deleted_at: null });
  });

  /** A pin with one published version, as the phase 5 pin editor will write it. */
  async function addPin(slug, { status = 'published', tourOrder, cardText = 'A sample card.', cardTitle = null, isExample = true }) {
    const project = await db('projects').where({ slug }).first('id');
    const [pin] = await db('map_pins').insert({ project_id: project.id, status, tour_order: tourOrder, is_example: isExample }).returning('id');
    const [version] = await db('map_pin_versions')
      .insert({ map_pin_id: pin.id, version_no: 1, card_title: cardTitle, card_text: cardText, art_key: 'bakery' })
      .returning('id');
    await db('map_pins').where({ id: pin.id }).update({ published_version_id: version.id, draft_version_id: version.id, published_at: new Date() });
    return pin.id;
  }

  test('an empty-state sentence and no example chip while no pin is published', async () => {
    const m = main(await page('/'));
    assert.ok(byKey(m, 'home.hero.lede_none'));
    assert.equal(byKey(m, 'home.hero.example_chip'), null);
  });

  test('published pins only, in tour order, with "See project"; example data hidden by the setting', async (t) => {
    const ids = [
      await addPin('books-by-canoe', { tourOrder: 2, cardTitle: 'Books by canoe' }),
      await addPin('bakery-training-kitchen', { tourOrder: 1 }),
      await addPin('rainwater-tanks-for-village-schools', { status: 'draft', tourOrder: 3 }),
      await addPin('cyclone-ready-home-repairs', { tourOrder: 4, cardText: '   ' }),
    ];
    t.after(async () => {
      await db('map_pins').whereIn('id', ids).update({ published_version_id: null, draft_version_id: null });
      await db('map_pin_versions').whereIn('map_pin_id', ids).del();
      await db('map_pins').whereIn('id', ids).del();
    });

    const tourPins = (doc) =>
      JSON.parse(/<script type="application\/json" id="pins-data"[^>]*>([\s\S]*?)<\/script>/.exec(doc.toString())[1]).features.map((f) => f.properties);
    let doc = await page('/');
    let m = main(doc);
    assert.deepEqual(
      tourPins(doc).map((p) => p.title),
      ['Bakery training kitchen', 'Books by canoe'],
      'published pins with card text, tour order first; a pin with no card title shows its project name',
    );
    // §7.7 "See project": the bakery has a published business profile, so its card
    // links to the business page.
    assert.equal(tourPins(doc)[0].projectUrl, '/our-businesses/bakery-training-kitchen');
    assert.ok(byKey(m, 'home.hero.example_chip'), 'the hero shows the "Example data" chip');

    await setShowExamples(false);
    try {
      doc = await page('/');
      m = main(doc);
      assert.equal(tourPins(doc).length, 0, 'example pins hidden');
      assert.ok(byKey(m, 'home.hero.lede_none'));
      assert.equal(byKey(m, 'home.hero.example_chip'), null);
    } finally {
      await setShowExamples(true);
    }
  });
});

// The public Privacy and Accessibility texts must match their drafts in docs/ word
// for word, so a change to one without the other fails here.
describe('Privacy and Accessibility are seeded from the drafts in docs/ (§6.3)', () => {
  // Words only, so markdown and HTML markup, quotes and apostrophes don't matter.
  const words = (text) =>
    text
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .toLowerCase()
      .split(/[^a-z0-9&]+/)
      .filter(Boolean);
  const section = (file, heading) => {
    const md = readFileSync(join(ROOT_DIR, 'docs', file), 'utf8');
    const start = md.indexOf(`## ${heading}\n`);
    assert.ok(start >= 0, `${file} has "## ${heading}"`);
    const rest = md.slice(start + heading.length + 4);
    const end = rest.search(/^## /m);
    return end < 0 ? rest : rest.slice(0, end);
  };

  for (const [file, heading, key] of [
    ['PRIVACY_POLICY.md', 'Policy text', 'privacy.body'],
    ['ACCESSIBILITY.md', 'Statement text', 'accessibility.body'],
  ]) {
    test(`${key} matches "${heading}" in docs/${file}`, () => {
      const md = readFileSync(join(ROOT_DIR, 'docs', file), 'utf8');
      assert.match(md, /Draft for SRCA review/);
      assert.deepEqual(words(REGISTRY_BY_KEY.get(key).default), words(section(file, heading)));
    });
  }
});

// The Website editor groups blocks by page name; a name with no blocks would be an
// empty, confusing page in the editor.
test('every named page in the editor’s page order exists in the registry', async () => {
  const { PAGE_ORDER } = await import('../../src/services/approvals-website.js');
  const { REGISTRY } = await import('../../src/content/registry.js');
  const pages = new Set(REGISTRY.map((b) => b.page));
  for (const p of PAGE_ORDER.filter((x) => x.name)) {
    assert.ok(pages.has(p.name), `"${p.name}" is in PAGE_ORDER but no registry block uses that page`);
  }
});
