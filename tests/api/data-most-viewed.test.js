// Data → Website page views (final polish D7, D8; review finding on "Most-viewed
// projects"): the most-viewed projects and the pages list name live projects only, and
// example projects only while example data is shown. In production example data stays
// hidden while "Show example projects on the website" is on, so example project pages
// collect real views; those, a draft's and a deleted project's must not be listed (or
// linked) on Data. Their views still count in the period's total.

// Set-up: one database (plain seed); a viewer session (View only staff read Data). The
// before() hook makes four projects (live, deleted, draft, example) and gives each a
// different number of page views two days ago in page_view_counts (daily counts per
// path, never per visitor), with the hidden ones viewed most, so a leak would put them
// at the top of the list. The settings are set as in production for the whole file.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
const insights = await import('../../src/services/insights.js');
const { crmClock } = await import('../../src/services/crm.js');

const tag = randomUUID().slice(0, 6);
const today = (await crmClock()).today;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const p = {};
let viewer;

async function project(name, { example = false, deleted = false, draft = false } = {}) {
  const focus = await db('focus_areas').first('id');
  const type = await db('project_types').first('id');
  const province = await db('provinces').first('id');
  const slug = `mv-${randomUUID().slice(0, 8)}`;
  const [row] = await db('projects')
    .insert({
      slug,
      name,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Auki',
      status: 'active',
      start_date: '2025-06-01',
      is_example: example,
      is_draft: draft,
      deleted_at: deleted ? new Date() : null,
    })
    .returning('id');
  return { id: Number(row.id), slug, name };
}

async function setExamples({ data, projects }) {
  await setSetting('show_example_data', data, null);
  await setSetting('show_example_projects', projects, null);
  clearSettingsCache();
}

before(async () => {
  ({ cookie: viewer } = await signedInCookie(['viewer']));
  p.live = await project(`Most viewed live ${tag}`);
  p.deleted = await project(`Most viewed deleted ${tag}`, { deleted: true });
  p.draft = await project(`Most viewed draft ${tag}`, { draft: true });
  p.example = await project(`Most viewed example ${tag}`, { example: true });
  const day = addDays(today, -2);
  await db('page_view_counts').insert([
    { path: `/projects/${p.deleted.slug}`, day, views: 40 },
    { path: `/projects/${p.draft.slug}`, day, views: 30 },
    { path: `/projects/${p.example.slug}`, day, views: 20 },
    { path: `/projects/${p.live.slug}`, day, views: 10 },
  ]);
  // Production: example data hidden, example projects shown on the website (this
  // file's own database, dropped after it).
  await setExamples({ data: false, projects: true });
});

const hidden = () => [p.deleted, p.draft, p.example];

// Lists name only projects the reader may be pointed to; the total is still the honest
// number of views the site received.
describe('Most-viewed projects and the pages list (D7, D8)', () => {
  test('a viewer’s Data page lists the live project only: no draft, deleted or example project, no link to them', async () => {
    const res = await request.get('/admin/data?range=30d').set('Cookie', viewer).expect(200);
    assert.ok(res.text.includes(p.live.name), 'the live project is listed');
    assert.ok(res.text.includes(`href="/admin/projects/${p.live.id}"`));
    for (const x of hidden()) {
      assert.ok(!res.text.includes(x.name), `${x.name} is not named`);
      assert.ok(!res.text.includes(`href="/admin/projects/${x.id}"`), `${x.name} is not linked`);
      assert.ok(!res.text.includes(`/projects/${x.slug}`), `${x.name}'s page is not in the pages list`);
    }
  });

  test('the figures: the lists leave them out, the total still counts every view', async () => {
    const data = await insights.insightsData('30d');
    assert.deepEqual(data.views.topProjects.map((x) => x.id), [p.live.id]);
    assert.ok(!data.views.pages.some((pg) => hidden().some((x) => pg.path === `/projects/${x.slug}`)));
    assert.ok(data.views.pages.some((pg) => pg.path === `/projects/${p.live.slug}`));
    assert.ok(data.views.total >= 100, 'views on any page still count in the total');
  });

  test('with example data shown the example project is listed; drafts and deleted projects never are', async () => {
    await setExamples({ data: true, projects: true });
    try {
      const data = await insights.insightsData('30d');
      assert.deepEqual(data.views.topProjects.map((x) => x.id), [p.example.id, p.live.id]);
      const res = await request.get('/admin/data?range=30d').set('Cookie', viewer).expect(200);
      assert.ok(res.text.includes(p.example.name));
      assert.ok(!res.text.includes(p.deleted.name) && !res.text.includes(p.draft.name));
    } finally {
      await setExamples({ data: false, projects: true });
    }
  });
});
