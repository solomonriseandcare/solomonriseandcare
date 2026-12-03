// Regression tests from the overnight sweep of the public views (2026-12-02), one
// describe per fixed finding:
//   1. a project page without a photo of its own previews its area banner (og:image),
//      not the generic flyer (meta-social.ejs falls back to bannerImageKey);
//   2. Home's #project-dots marks an example project, so the tour badges its dot
//      "Example" (§2.3, D7, DECISIONS §122);
//   3. a submission's "a link or a PDF" error, sent back by the server, is tied to the
//      "Link to your work" box (aria-invalid, aria-describedby), as apply.js does;
//   4. a field-only account's 403 under /admin offers the field app, not the Dashboard
//      that answers 403 again;
//   5. the footer's copyright year is the year in the staff time zone (Honiara), not
//      the server's (UTC on Beanstalk).
//
// The app runs with STAFF_TZ=Pacific/Guadalcanal (production's value) for test 5.

import { test, describe, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { app, request, db, agent } = await createTestApp({ env: { STAFF_TZ: 'Pacific/Guadalcanal' } });
const { default: config } = await import('../../src/config.js');
const cms = await import('../../src/services/cms.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { signRenderTime } = await import('../../src/services/spam.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const portal = await import('../../src/services/portal.js');

const html = (res) => parse(res.text, { comment: false });
const origin = config.publicOrigin;
const tag = () => randomBytes(3).toString('hex');

async function setSetting(key, on) {
  await db('settings').insert({ key, value: JSON.stringify(on) }).onConflict('key').merge();
  clearSettingsCache();
}

/** A published project with a published version and no photo at all. */
async function makeProject({ isExample = false, focusKey = 'water', lat = null, lon = null } = {}) {
  const slug = `sweep-pv-${tag()}`;
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: focusKey }).first('id');
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Sweep project ${slug}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Gizo',
      status: 'active',
      start_date: '2026-01-05',
      is_published: true,
      is_example: isExample,
      public_lat: lat,
      public_lon: lon,
    })
    .returning('id');
  const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: `Summary of ${slug}.` }).returning('id');
  await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return { id: p.id, slug };
}

before(async () => {
  await cms.syncRegistry();
  cms.clearCache();
});

describe('1. og:image on a record page without a photo of its own', () => {
  test('a project with no usable photo previews its Our work area banner, as its page shows', async () => {
    const project = await makeProject();
    const { pillar } = await db('projects as p')
      .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
      .join('pillars as pl', 'pl.id', 'fa.pillar_id')
      .where('p.id', project.id)
      .first('pl.key as pillar');
    const doc = html(await request.get(`/projects/${project.slug}`).expect(200));
    // The banner is the area's photo (recordBanner's bannerImageKey) …
    const key = `our_work.${pillar}.hero.image`;
    assert.ok(doc.querySelector(`.page-hero__bg [data-cms-key="${key}"]`), 'the page shows the area banner');
    // … and the link preview is that same picture, on the site's own origin.
    const helpers = cms.helpersFor({ app, query: {}, session: {}, user: null });
    const expected = `${origin}${helpers.value(key).src}`;
    const og = doc.querySelector('head meta[property="og:image"]').getAttribute('content');
    assert.notEqual(og, `${origin}/brand/v1/share-link.png`, 'not the generic flyer');
    assert.equal(og, expected);
    assert.equal(doc.querySelector('head meta[name="twitter:image"]').getAttribute('content'), expected);
  });
});

describe('2. Home’s project dots mark an example project', () => {
  after(async () => {
    await setSetting('show_example_projects', false);
  });

  test('with "Show example projects" on, an example dot carries isExample: true; a real one false', async () => {
    await setSetting('show_example_data', false);
    await setSetting('show_example_projects', true);
    const example = await makeProject({ isExample: true, lat: -9.28, lon: 159.72 });
    const real = await makeProject({ lat: -9.43, lon: 159.95 });
    const doc = html(await request.get('/').expect(200));
    const dots = JSON.parse(doc.querySelector('#project-dots').text);
    const ex = dots.find((d) => d.id === example.id);
    const re = dots.find((d) => d.id === real.id);
    assert.ok(ex, 'the example project is a dot (no pin, so not a tour stop)');
    assert.equal(ex.isExample, true, 'the example dot is marked, so tour.js badges it');
    assert.ok(re, 'the real project is a dot');
    assert.equal(re.isExample, false);
    // The badge's words reach the script.
    const strings = JSON.parse(doc.querySelector('#tour-strings').text);
    assert.ok(strings['global.example_badge'], 'global.example_badge is in #tour-strings');
  });
});

describe('3. a submission sent back for "a link or a PDF"', () => {
  test('the Link to your work box is marked invalid and described by the error', async () => {
    await resetRateLimits();
    const { id: pillarId } = await db('pillars').where({ key: 'education' }).first('id');
    const [problem] = await db('open_problems')
      .insert({
        slug: `sweep-pv-problem-${tag()}`,
        title: 'Sweep submission problem',
        summary: 'A problem with no funding.',
        details: 'Details.',
        pillar_id: pillarId,
        skills_wanted: 'Testing',
        funding_available_usd: null,
        applications_open_at: db.raw("now() - interval '1 day'"),
        applications_close_at: db.raw("now() + interval '30 days'"),
        status: 'open',
      })
      .returning(['id', 'slug']);
    const here = `${portal.APPLY_PATH}/${problem.slug}`;
    const a = agent();
    const csrf = csrfFrom((await a.get('/login').expect(200)).text);
    const answers = {
      form_ts: signRenderTime(Date.now() - 5000),
      website: '',
      name: 'Lena Lead',
      email: `lena-${tag()}@uni-sweep.edu`,
      team_name: 'Team Sweep',
      university: 'Sweep University',
      program: 'Civil engineering',
      faculty_advisor: '',
      country: 'US',
      state: 'UT',
      proposal_summary: 'We designed and tested a simple water log.',
      work_link: '',
      consent: '1',
    };
    let req = a.post(`${here}?_csrf=${encodeURIComponent(csrf)}`);
    for (const [k, v] of Object.entries(answers)) req = req.field(k, v);
    const res = await req;
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `${here}#apply-errors`);

    const doc = html(await a.get(here).expect(200));
    assert.ok(doc.querySelector('#app-work-error[data-cms-key="universities.apply.errors.work"]'), 'the server printed the error');
    const box = doc.querySelector('#app-work_link');
    assert.equal(box.getAttribute('aria-invalid'), 'true');
    const describedBy = (box.getAttribute('aria-describedby') ?? '').split(' ');
    assert.ok(describedBy.includes('app-work-error'), `aria-describedby="${describedBy.join(' ')}"`);
    assert.ok(describedBy.includes('app-work_link-help'), 'its help is still named');
    // The error list's link still lands on that box.
    assert.ok(doc.querySelector('[data-error-summary] a[href="#app-work_link"]') ?? doc.querySelector('a[href="#app-work_link"]'), 'summary link to the box');
  });
});

describe('4. a field-only account’s 403 under /admin', () => {
  test('the page’s button goes to the field app, not to another 403', async () => {
    const field = await createUser({ roles: ['field'] });
    const f = agent();
    await signIn(f, field);
    const res = await f.get('/admin/inquiries').expect(403);
    const button = html(res).querySelector('.error-page a.button');
    assert.ok(button, 'the error page has its button');
    assert.equal(button.getAttribute('href'), '/field/');
    assert.equal(button.text.trim(), 'Go to Rise On The Go');
    // The address the button names opens for this account.
    const app = await f.get('/field/');
    assert.notEqual(app.status, 403);
  });

  test('an admin’s 404 under /admin still offers the Dashboard', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    const res = await a.get('/admin/no-such-page').expect(404);
    const button = html(res).querySelector('.error-page a.button');
    assert.equal(button.getAttribute('href'), '/admin');
    assert.equal(button.text.trim(), 'Go to the Dashboard');
  });
});

describe('5. the footer’s copyright year', () => {
  test('on 1 January in Honiara (31 December UTC) the footer already shows the new year', async () => {
    assert.equal(config.staffTz, 'Pacific/Guadalcanal');
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T22:00:00Z') });
    let res;
    try {
      res = await request.get('/about').expect(200);
    } finally {
      mock.timers.reset();
    }
    const line = html(res).querySelector('footer [data-cms-key="global.footer.copyright"]');
    assert.ok(line, 'the copyright line');
    assert.match(line.text, /2027/);
    assert.doesNotMatch(line.text, /2026/);
  });
});
