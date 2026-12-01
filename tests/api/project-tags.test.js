// Project tags: Admin → Projects → Tags (add, rename, remove), the tag boxes on the
// project form (a new project starts with its pillar's tag), and Our impact's project
// list with its tag filter, which works as plain links without JavaScript.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { staffToday } = await import('../../src/services/checkins.js');

const people = {};
let refs;
let today;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const text = (el) => el?.text.replace(/\s+/g, ' ').trim() ?? null;
const tagId = async (slug) => (await db('project_tags').where({ slug }).first('id')).id;
const tagsOf = (projectId) =>
  db('project_tag_links as l').join('project_tags as t', 't.id', 'l.tag_id').where('l.project_id', projectId).orderBy('t.sort_order').pluck('t.slug');

let seq = 0;
async function create(who, overrides = {}) {
  seq += 1;
  const res = await form(who, '/admin/projects', {
    name: `Tagged project ${process.pid}-${seq}`,
    projectTypeId: refs.school.id,
    provinceId: refs.province.id,
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate: today,
    ...overrides,
  });
  assert.equal(res.status, 303, `created (got ${res.status})`);
  const id = Number(/\/admin\/projects\/(\d+)\/plan/.exec(res.headers.location)[1]);
  return db('projects').where({ id }).first();
}

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

describe('Admin → Projects → Tags', () => {
  test('the three pillars are seeded as tags', async () => {
    const tags = await db('project_tags').orderBy('sort_order').select('name', 'slug');
    assert.deepEqual(tags, [
      { name: 'Education', slug: 'education' },
      { name: 'Basic human needs', slug: 'basic-needs' },
      { name: 'Job creation', slug: 'job-creation' },
    ]);
  });

  test('an editor adds, renames and removes a tag; the address stays on rename', async () => {
    const add = await form(people.editor, '/admin/projects/tags', { name: '  Women’s groups ' });
    assert.equal(add.status, 303);
    const tag = await db('project_tags').where({ name: 'Women’s groups' }).first();
    assert.equal(tag.slug, 'women-s-groups');

    const dupe = await form(people.editor, '/admin/projects/tags', { name: 'women’s GROUPS' });
    assert.equal(dupe.status, 422);
    assert.match(dupe.text, /There is already a tag called/);

    assert.equal((await form(people.editor, `/admin/projects/tags/${tag.id}`, { name: 'Women’s savings groups' })).status, 303);
    const renamed = await db('project_tags').where({ id: tag.id }).first();
    assert.equal(renamed.name, 'Women’s savings groups');
    assert.equal(renamed.slug, 'women-s-groups', 'shared filter links keep working');

    const confirm = await page(people.editor, `/admin/projects/tags/${tag.id}/delete`).expect(200);
    assert.match(confirm.text, /Remove the tag “Women’s savings groups”\?/);
    assert.equal((await form(people.editor, `/admin/projects/tags/${tag.id}/delete`, {})).status, 303);
    assert.equal(await db('project_tags').where({ id: tag.id }).first(), undefined);
    const logged = await db('audit_log').where({ entity_type: 'project_tag', entity_id: String(tag.id) }).orderBy('id').pluck('action');
    assert.deepEqual(logged, ['project_tag.create', 'project_tag.update', 'project_tag.delete']);
  });

  test('viewers see the list but cannot change it', async () => {
    const list = await page(people.viewer, '/admin/projects/tags').expect(200);
    assert.match(list.text, /Basic human needs/);
    assert.doesNotMatch(list.text, /Add a tag/);
    assert.equal((await form(people.viewer, '/admin/projects/tags', { name: 'Nope' })).status, 403);
  });
});

describe('tags on the project form', () => {
  test('a new project with no tag ticked starts with its pillar’s tag', async () => {
    const project = await create(people.editor);
    assert.deepEqual(await tagsOf(project.id), ['education']);
  });

  test('ticked tags are saved, and unticking all of them on Details clears them', async () => {
    const project = await create(people.editor, { tagsSent: '1', tagIds: [await tagId('basic-needs'), await tagId('job-creation')] });
    assert.deepEqual(await tagsOf(project.id), ['basic-needs', 'job-creation']);

    const details = await page(people.editor, `/admin/projects/${project.id}`).expect(200);
    const doc = parse(details.text);
    const ticked = doc.querySelectorAll('input[name="tagIds"][checked]').map((i) => i.getAttribute('value'));
    assert.deepEqual(ticked.map(Number), [await tagId('basic-needs'), await tagId('job-creation')]);

    const res = await form(people.editor, `/admin/projects/${project.id}`, {
      name: project.name,
      projectTypeId: project.project_type_id,
      focusAreaId: project.focus_area_id,
      provinceId: project.province_id,
      areaLabel: project.area_label,
      status: project.status,
      startDate: project.start_date,
      tagsSent: '1',
      expectedUpdatedAt: doc.querySelector('input[name="expectedUpdatedAt"]').getAttribute('value'),
    });
    assert.equal(res.status, 303);
    assert.deepEqual(await tagsOf(project.id), []);
  });
});

describe('Our impact', () => {
  test('a table of results, every published project with its tags, and a filter that works without JavaScript', async () => {
    const school = await create(people.admin, { isPublished: 'on' });
    const water = await create(people.admin, { isPublished: 'on', tagsSent: '1', tagIds: [await tagId('basic-needs')] });
    await create(people.admin); // not published: neither listed nor counted

    const doc = parse((await request.get('/about/impact').expect(200)).text);
    assert.equal(doc.querySelector('.page-hero__intro'), null, 'no sentence under the heading');
    assert.equal(doc.querySelector('.page-hero__bg-img').getAttribute('src'), '/img/heroes/impact.jpg');

    // "Results so far" is a table of the public results (team request, 2026-12-01), one
    // row per v_public_results figure with a number, in the order staff set.
    const expected = await db('v_public_results as r')
      .join('metric_definitions as md', 'md.id', 'r.metric_definition_id')
      .leftJoin('pillars as pl', 'pl.id', 'r.pillar_id')
      .whereNotNull('r.value')
      .andWhere('r.source_report_count', '>', 0)
      .orderByRaw('md.public_order, pl.sort_order nulls last, r.metric_definition_id')
      .pluck('r.metric_definition_id');
    const table = doc.querySelector('#results table.results-table');
    if (expected.length) {
      assert.deepEqual(table.querySelectorAll('thead th').map(text), ['Result', 'Number', 'As of']);
      assert.deepEqual(table.querySelectorAll('tbody tr').map((tr) => tr.getAttribute('data-cms-source')), expected.map((id) => `metric:${id}`));
      for (const tr of table.querySelectorAll('tbody tr')) {
        assert.ok(text(tr.querySelector('.results-table__value')), 'a number');
        assert.ok(tr.querySelector('details.results-table__how'), 'how we count it');
      }
    } else {
      assert.equal(table, null);
      assert.ok(doc.querySelector('#results [data-cms-key="impact.results.empty"]'));
    }
    // The three headline figures sit in the header, above the table (user request).
    const figures = doc.querySelectorAll('.impact-figures .impact-figure');
    assert.deepEqual(figures.map((f) => text(f.querySelector('.impact-figure__label'))), ['Children kept in school', 'WASH stations built for families', 'Local jobs created']);
    const hero = doc.querySelector('.page-hero.page-hero--joined');
    assert.ok(hero?.nextElementSibling?.classList.contains('impact-figures'), 'the figures follow the banner');

    const card = (id) => doc.querySelector(`[data-impact-card][data-cms-source="project:${id}"]`);
    assert.deepEqual(card(school.id).querySelectorAll('.pill').map(text), ['Education']);
    assert.equal(card(water.id).querySelector('a').getAttribute('href'), `/projects/${water.slug}`);
    assert.equal(doc.querySelectorAll('[data-impact-card][hidden]').length, 0);

    const chips = doc.querySelectorAll('.impact-chip').map(text);
    assert.equal(chips[0], 'All projects');
    assert.ok(chips.includes('Education') && chips.includes('Basic human needs'));

    const filtered = parse((await request.get('/about/impact?tag=basic-needs').expect(200)).text);
    assert.equal(text(filtered.querySelector('.impact-chip[aria-current="true"]')), 'Basic human needs');
    assert.ok(filtered.querySelector(`[data-cms-source="project:${school.id}"]`).hasAttribute('hidden'));
    assert.ok(!filtered.querySelector(`[data-cms-source="project:${water.id}"]`).hasAttribute('hidden'));

    const unknown = parse((await request.get('/about/impact?tag=no-such-tag').expect(200)).text);
    assert.equal(text(unknown.querySelector('.impact-chip[aria-current="true"]')), 'All projects', 'an unknown tag shows everything');
  });
});
