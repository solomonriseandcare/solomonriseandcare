// Projects → Tags & indicators (brief 2.3): two lists with how many projects use each,
// Rename, + New and Remove; Remove retires an item still in use (no longer offered, off
// the website or the public results, past entries keep their numbers) and deletes an
// unused one; Bring back; each indicator's On website switch (is_public + approval,
// only with SRCA's own meaning). Replaces project-tags.test.js and the Numbers we
// count screen tests.
//
// Set-up: one app and database for the file, one published example project, ready
// sessions from signedInCookie (the "editor" here is an admin since R23) and a field
// user who "sends" the approved entries written straight to the tables. Admin actions
// go through the real form routes; a few rules are checked on the services
// (projectTags.js, metrics.js) directly. Why "retire" rather than delete: an item
// still used by a project or by past numbers must not vanish from history, so Remove
// only hides it from new choices and from the public site; an unused one is deleted.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';
import { impactPages } from '../helpers/impact.js';

const { request, db } = await createTestApp();
const tagsService = await import('../../src/services/projectTags.js');
const metrics = await import('../../src/services/metrics.js');

let admin;
let editor;
let viewer;
let fieldUser;
let projectId;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
// The flash message shown once on the next page; tick() makes names unique.
const flashOf = async (who) => /class="toast__text">([^<]*)</.exec((await page(who, '/admin/projects/tags').expect(200)).text)?.[1] ?? '';
const tag = (id) => db('project_tags').where({ id }).first();
const metric = (id) => db('metric_definitions').where({ id }).first();
const tick = () => randomBytes(3).toString('hex');

before(async () => {
  admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  viewer = await session(['viewer']);
  fieldUser = await createUser({ roles: ['field'] });
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const [p] = await db('projects')
    .insert({
      slug: `tags-ind-${tick()}`,
      name: 'Tags and indicators example project',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id,
      province_id: (await db('provinces').orderBy('id').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      status: 'active',
      start_date: '2026-01-01',
      is_published: true,
      is_example: true,
    })
    .returning('id');
  projectId = p.id;
});

// One approved entry holding a value for this metric, so the metric counts as used.
async function approvedValue(metricId, value) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: fieldUser.id,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: admin.id,
      reviewed_at: new Date(),
      client_app_version: 'test',
      is_example: true,
    })
    .returning('id');
  await db('field_metric_values').insert({ report_id: r.id, metric_definition_id: metricId, value });
  return r.id;
}

describe('the tab', () => {
  test('both lists with how many projects use each; viewers read but cannot change', async () => {
    const res = await page(viewer, '/admin/projects/tags').expect(200);
    assert.match(res.text, /id="indicators-h"[^>]*>Indicators</);
    assert.match(res.text, /id="tags-h"[^>]*>Tags</);
    assert.match(res.text, /Education/);
    assert.doesNotMatch(res.text, /\+ New tag|\+ New indicator/);
    assert.doesNotMatch(res.text, /style=/, 'no inline styles (CSP)');
    await form(viewer, '/admin/projects/tags', { name: 'Nope' }).expect(403);
    await form(viewer, '/admin/projects/indicators', { label: 'Nope', unit: 'things' }).expect(403);
    const asAdmin = await page(admin, '/admin/projects/tags').expect(200);
    assert.match(asAdmin.text, /\+ New tag/);
    assert.match(asAdmin.text, /\+ New indicator/);
  });

  test('the old Project tags and Numbers we count addresses answer 301', async () => {
    const t = await db('project_tags').first('id');
    assert.equal((await page(editor, `/admin/projects/tags/${t.id}/delete`).expect(301)).headers.location, '/admin/projects/tags');
    assert.equal((await page(editor, '/admin/projects/numbers/new').expect(301)).headers.location, '/admin/projects/tags#indicators');
  });
});

describe('tags', () => {
  test('an editor adds and renames a tag; its address stays on rename', async () => {
    const name = `Example tag ${tick()}`;
    await form(editor, '/admin/projects/tags', { name }).expect(303);
    const row = await db('project_tags').where({ name }).first();
    assert.ok(row);
    await form(editor, `/admin/projects/tags/${row.id}`, { name: `${name} renamed` }).expect(303);
    const after = await tag(row.id);
    assert.equal(after.name, `${name} renamed`);
    assert.equal(after.slug, row.slug, 'the slug stays');
    await form(editor, '/admin/projects/tags', { name: '' }).expect(303);
    assert.match(await flashOf(editor), /Give the tag a name/);
  });

  test('Remove retires a tag in use (kept on its projects, not offered) and deletes an unused one; Bring back', async () => {
    const used = await tagsService.createTag({ name: `Used tag ${tick()}` }, { user: admin });
    const unused = await tagsService.createTag({ name: `Unused tag ${tick()}` }, { user: admin });
    await db('project_tag_links').insert({ project_id: projectId, tag_id: used.id });

    await form(editor, `/admin/projects/tags/${used.id}/remove`).expect(303);
    assert.match(await flashOf(editor), /It was on 1 project, so it is kept for them/);
    assert.ok((await tag(used.id)).retired_at, 'retired');
    assert.ok(await db('project_tag_links').where({ project_id: projectId, tag_id: used.id }).first(), 'the link is kept');
    assert.ok(!(await tagsService.listTags()).some((t) => t.id === used.id), 'not offered');
    assert.ok((await tagsService.listTags({ includeRetired: true })).some((t) => t.id === used.id));
    await assert.rejects(db.transaction((trx) => tagsService.setProjectTags(trx, projectId, [used.id])), { status: 422 });
    // A project saved without it keeps the retired link (it is not on the form).
    await db.transaction((trx) => tagsService.setProjectTags(trx, projectId, []));
    assert.ok(await db('project_tag_links').where({ project_id: projectId, tag_id: used.id }).first());
    assert.ok(await db('audit_log').where({ action: 'project_tag.retire', entity_id: String(used.id) }).first());
    const listed = await page(editor, '/admin/projects/tags').expect(200);
    assert.match(listed.text, /Removed \(\d+\)/);

    await form(editor, `/admin/projects/tags/${unused.id}/remove`).expect(303);
    assert.equal(await tag(unused.id), undefined, 'deleted');
    assert.match(await flashOf(editor), /Deleted the tag/);

    // Off the public website: no pill on Our impact and no filter chip, on any page of
    // its list (12 cards a page, DECISIONS §154).
    const impactText = async () => (await impactPages(request)).map((d) => d.raw).join('\n');
    assert.doesNotMatch(await impactText(), new RegExp(used.name));

    await form(editor, `/admin/projects/tags/${used.id}/restore`).expect(303);
    assert.match(await impactText(), new RegExp(used.name), 'back on Our impact');
    assert.equal((await tag(used.id)).retired_at, null);
    assert.ok(await db('audit_log').where({ action: 'project_tag.restore', entity_id: String(used.id) }).first());
  });

  test('adding a tag with a removed tag’s name brings that one back', async () => {
    const t = await tagsService.createTag({ name: `Comeback tag ${tick()}` }, { user: admin });
    await db('project_tag_links').insert({ project_id: projectId, tag_id: t.id });
    await tagsService.removeTag(t.id, { user: admin });
    await form(editor, '/admin/projects/tags', { name: t.name.toUpperCase() }).expect(303);
    assert.equal((await tag(t.id)).retired_at, null);
    assert.equal(await db('project_tags').whereRaw('lower(name) = lower(?)', [t.name]).count({ n: '*' }).first().then((r) => Number(r.n)), 1);
  });

  test('a retired pillar tag is not given to new projects', async () => {
    const focus = await db('focus_areas').whereNotNull('pillar_id').first('id', 'pillar_id');
    const pillarTag = await db('project_tags').where({ pillar_id: focus.pillar_id }).first('id');
    if (!pillarTag) return;
    const before = await db.transaction((trx) => tagsService.defaultTagIds(trx, focus.id));
    assert.ok(before.includes(pillarTag.id));
    await db('project_tags').where({ id: pillarTag.id }).update({ retired_at: new Date() });
    try {
      assert.ok(!(await db.transaction((trx) => tagsService.defaultTagIds(trx, focus.id))).includes(pillarTag.id));
    } finally {
      await db('project_tags').where({ id: pillarTag.id }).update({ retired_at: null });
    }
  });
});

// Indicators are the numbers field staff report. Only admins add them. A new one is
// private until an admin turns On website, which also needs SRCA's own written meaning,
// so the public never sees a number without its definition.
describe('indicators', () => {
  test('+ New indicator (admins): a name and a unit, plain defaults; the same name gives the existing one', async () => {
    const label = `Example wells ${tick()}`;
    await form(admin, '/admin/projects/indicators', { label, unit: 'wells' }).expect(303);
    const row = await db('metric_definitions as md').join('metric_definition_versions as v', 'v.id', 'md.published_version_id').where('v.label', label).first('md.*');
    assert.ok(row);
    assert.equal(row.unit, 'wells');
    assert.equal(row.aggregation, 'sum');
    assert.equal(row.is_public, false);
    const again = await metrics.createIndicator({ label: label.toUpperCase(), unit: 'wells' }, { user: admin });
    assert.equal(again.id, row.id);
    assert.equal(again.reused, true);
    const hours = await metrics.createIndicator({ label: `Example hours ${tick()}`, unit: 'hours' }, { user: admin });
    assert.equal((await metric(hours.id)).value_type, 'decimal');
  });

  // Julian 2026-12-03: "when creating the new indicator they should be able to indicate
  // running total or active right now. shouldn't have to go into data to do that".
  test('+ New indicator: How it counts sets running total (sum) or active right now (latest); a bad choice is refused', async () => {
    const list = await page(admin, '/admin/projects/tags').expect(200);
    assert.match(list.text, /How it counts/);
    assert.match(list.text, /name="counting" value="running_total" checked/);
    assert.match(list.text, /name="counting" value="active_now"/);

    const active = `Example stations working ${tick()}`;
    await form(admin, '/admin/projects/indicators', { label: active, unit: 'stations', counting: 'active_now' }).expect(303);
    const a = await db('metric_definitions as md').join('metric_definition_versions as v', 'v.id', 'md.published_version_id').where('v.label', active).first('md.*');
    assert.equal(a.aggregation, 'latest');
    assert.equal(a.period, 'all_time');
    const audit = await db('audit_log').where({ action: 'metric.create', entity_id: String(a.id) }).first();
    assert.equal((typeof audit.after === 'string' ? JSON.parse(audit.after) : audit.after).aggregation, 'latest');

    const total = await metrics.createIndicator({ label: `Example served ${tick()}`, unit: 'people', counting: 'running_total' }, { user: admin });
    assert.equal((await metric(total.id)).aggregation, 'sum');

    const bad = `Example bad ${tick()}`;
    await form(admin, '/admin/projects/indicators', { label: bad, unit: 'things', counting: 'whatever' }).expect(303);
    assert.match(await flashOf(admin), /Choose how it counts/);
    assert.equal(await db('metric_definition_versions').where({ label: bad }).first(), undefined);
  });

  test('Rename: Over what time is on the indicator page; changing it takes it off the website; leaving it out keeps it', async () => {
    const m = await metrics.createIndicator({ label: `Period indicator ${tick()}`, unit: 'people' }, { user: admin });
    const label = (await metrics.getIndicator(m.id)).label;
    await metrics.updateIndicator(m.id, { label, unit: 'people', aggregation: 'sum', definitionText: 'Example meaning written for the test.' }, { user: admin });
    await metrics.setIndicatorOnWebsite(m.id, true, { user: admin });

    const edit = await page(admin, `/admin/projects/indicators/${m.id}`).expect(200);
    assert.match(edit.text, /Over what time/);
    assert.match(edit.text, /name="period" value="all_time" checked/);
    const expectedUpdatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(edit.text)[1];
    await form(admin, `/admin/projects/indicators/${m.id}`, { label, unit: 'people', aggregation: 'sum', period: 'year', definitionText: 'Example meaning written for the test.', expectedUpdatedAt }).expect(303);
    let row = await metric(m.id);
    assert.equal(row.period, 'year');
    assert.equal(row.approved_at, null, 'a period change clears the approval');

    await metrics.updateIndicator(m.id, { label, unit: 'people', aggregation: 'sum', definitionText: 'Example meaning written for the test.' }, { user: admin });
    row = await metric(m.id);
    assert.equal(row.period, 'year', 'no period posted keeps the saved one');

    const viewerPage = await page(viewer, `/admin/projects/indicators/${m.id}`).expect(200);
    assert.match(viewerPage.text, /Over what time/);
  });

  test('Remove retires an indicator with numbers (they stay; it leaves the public results) and deletes an unused one', async () => {
    const used = await metrics.createIndicator({ label: `Used indicator ${tick()}`, unit: 'people' }, { user: admin });
    await metrics.updateIndicator(used.id, { label: (await metrics.getIndicator(used.id)).label, unit: 'people', aggregation: 'sum', definitionText: 'Example meaning written for the test.' }, { user: admin });
    await metrics.setIndicatorOnWebsite(used.id, true, { user: admin });
    await approvedValue(used.id, 12);
    assert.ok(await db('v_public_metrics').where({ id: used.id }).first(), 'public before');

    await form(admin, `/admin/projects/indicators/${used.id}/remove`).expect(303);
    const row = await metric(used.id);
    assert.ok(row.retired_at, 'retired');
    assert.equal(await db('v_public_metrics').where({ id: used.id }).first(), undefined, 'out of the public results');
    assert.equal(await db('v_public_results').where({ metric_definition_id: used.id }).first(), undefined);
    assert.equal(Number((await db('field_metric_values').where({ metric_definition_id: used.id }).count({ n: '*' }).first()).n), 1, 'past numbers kept');
    assert.ok(await db('audit_log').where({ action: 'metric.retire', entity_id: String(used.id) }).first());
    const tab = await page(admin, '/admin/projects/tags').expect(200);
    assert.match(tab.text, /Removed \(\d+\)/);

    await form(admin, `/admin/projects/indicators/${used.id}/restore`).expect(303);
    assert.equal((await metric(used.id)).retired_at, null);
    assert.ok(await db('v_public_metrics').where({ id: used.id }).first(), 'back in the results (still approved and public)');

    const unused = await metrics.createIndicator({ label: `Unused indicator ${tick()}`, unit: 'things' }, { user: admin });
    await form(admin, `/admin/projects/indicators/${unused.id}/remove`).expect(303);
    assert.equal(await metric(unused.id), undefined, 'deleted');
    assert.equal(await db('metric_definition_versions').where({ metric_definition_id: unused.id }).first(), undefined);
    assert.ok(await db('audit_log').where({ action: 'metric.delete', entity_id: String(unused.id) }).first());
  });

  test('ticked on a project counts as in use', async () => {
    const m = await metrics.createIndicator({ label: `Ticked indicator ${tick()}`, unit: 'things' }, { user: admin });
    await db('project_indicators').insert({ project_id: projectId, metric_definition_id: m.id, required: true, sort_order: 10 });
    const usage = await metrics.indicatorUsage(db, m.id);
    assert.equal(usage.projects, 1);
    assert.equal(usage.inUse, true);
    const out = await metrics.removeIndicator(m.id, { user: admin });
    assert.equal(out.retired, true);
    const listed = (await metrics.listIndicators()).find((i) => i.id === m.id);
    assert.equal(listed.projectCount, 1);
    assert.ok(listed.retiredAt);
  });

  test('On website: admins only, refused without SRCA’s own meaning; on = approved and public; off keeps approval', async () => {
    const m = await metrics.createIndicator({ label: `Switch indicator ${tick()}`, unit: 'people' }, { user: admin });
    await form(viewer, `/admin/projects/indicators/${m.id}/website`, { on: '1' }).expect(403);
    await form(admin, `/admin/projects/indicators/${m.id}/website`, { on: '1' }).expect(303);
    assert.match(await flashOf(admin), /Write what this indicator means first/);
    assert.equal((await metric(m.id)).is_public, false);

    // Rename: the edit page writes what it means.
    const edit = await page(admin, `/admin/projects/indicators/${m.id}`).expect(200);
    const expectedUpdatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(edit.text)[1];
    const label = (await metrics.getIndicator(m.id)).label;
    await form(admin, `/admin/projects/indicators/${m.id}`, { label, unit: 'people', aggregation: 'sum', definitionText: 'Example meaning written for the test.', expectedUpdatedAt }).expect(303);

    await form(admin, `/admin/projects/indicators/${m.id}/website`, { on: '1' }).expect(303);
    let row = await metric(m.id);
    assert.equal(row.is_public, true);
    assert.ok(row.approved_at);
    assert.ok(await db('v_public_metrics').where({ id: m.id }).first());
    assert.ok(await db('audit_log').where({ action: 'metric.show_on_website', entity_id: String(m.id) }).first());

    await form(admin, `/admin/projects/indicators/${m.id}/website`, { on: '0' }).expect(303);
    row = await metric(m.id);
    assert.equal(row.is_public, false);
    assert.ok(row.approved_at, 'approval kept');
    assert.equal(await db('v_public_metrics').where({ id: m.id }).first(), undefined);
    assert.ok(await db('audit_log').where({ action: 'metric.hide_from_website', entity_id: String(m.id) }).first());
  });

  // Changing how a number is counted (here sum to latest) is a change of meaning, so
  // it clears the approval and takes the number off the website until an admin turns it
  // back on.
  test('Rename: a counting change takes it off the website; a stale form is refused', async () => {
    const m = await metrics.createIndicator({ label: `Counting indicator ${tick()}`, unit: 'people' }, { user: admin });
    const label = (await metrics.getIndicator(m.id)).label;
    await metrics.updateIndicator(m.id, { label, unit: 'people', aggregation: 'sum', definitionText: 'Example meaning written for the test.' }, { user: admin });
    await metrics.setIndicatorOnWebsite(m.id, true, { user: admin });
    const out = await metrics.updateIndicator(m.id, { label, unit: 'people', aggregation: 'latest', definitionText: 'Example meaning written for the test.' }, { user: admin });
    assert.equal(out.approvalCleared, true);
    assert.equal((await metric(m.id)).approved_at, null);
    assert.equal(await db('v_public_metrics').where({ id: m.id }).first(), undefined);
    const stale = await form(admin, `/admin/projects/indicators/${m.id}`, { label, unit: 'people', aggregation: 'sum', definitionText: 'x', expectedUpdatedAt: new Date(0).toISOString() }).expect(409);
    assert.match(stale.text, /Someone else changed this indicator/);
    const viewerPage = await page(viewer, `/admin/projects/indicators/${m.id}`).expect(200);
    assert.doesNotMatch(viewerPage.text, /name="label"/, 'read-only for viewers');
  });
});

// The seeded indicators start with a "Needs SRCA definition" placeholder counting
// rule. A placeholder keeps the number off the website, so nothing half-defined is
// ever published.
describe('the seeded SRCA indicators (FA-2)', () => {
  test('Rename shows the counting rule; a placeholder rule keeps it off the website and the note names it; emptied or written, it can go on', async () => {
    const row = await db('metric_definitions').where({ key: 'employees' }).first();
    const id = row.id;
    const live = await db('metric_definition_versions').where({ id: row.published_version_id }).first();
    assert.match(live.dedupe_rule_text, /^Needs SRCA definition/, 'the seed starts with a placeholder counting rule');
    const edit = await page(admin, `/admin/projects/indicators/${id}`).expect(200);
    assert.match(edit.text, /<textarea[^>]+name="dedupeRuleText"/, 'the counting rule has a box');
    assert.match(edit.text, /Needs SRCA definition: how we avoid counting someone twice/);
    const base = { label: live.label, unit: row.unit, aggregation: row.aggregation };

    // The meaning written, the counting rule left as the placeholder: still off, and the list says which.
    await form(admin, `/admin/projects/indicators/${id}`, { ...base, definitionText: 'Example meaning written for the test.', dedupeRuleText: live.dedupe_rule_text }).expect(303);
    const tab = await page(admin, '/admin/projects/tags').expect(200);
    assert.match(tab.text, /Needs how it avoids counting twice: Rename/);
    await form(admin, `/admin/projects/indicators/${id}/website`, { on: '1' }).expect(303);
    assert.match(await flashOf(admin), /How we avoid counting twice/);
    assert.equal((await metric(id)).is_public, false);

    // Emptied: no counting rule, and the switch works.
    await form(admin, `/admin/projects/indicators/${id}`, { ...base, definitionText: 'Example meaning written for the test.', dedupeRuleText: '   ' }).expect(303);
    const emptied = await db('metric_definition_versions').where({ id: (await metric(id)).published_version_id }).first();
    assert.equal(emptied.dedupe_rule_text, null);
    await form(admin, `/admin/projects/indicators/${id}/website`, { on: '1' }).expect(303);
    assert.equal((await metric(id)).is_public, true);

    // While on the website a placeholder rule is refused next to its box; SRCA's own rule is saved.
    const refused = await form(admin, `/admin/projects/indicators/${id}`, { ...base, definitionText: 'Example meaning written for the test.', dedupeRuleText: 'Needs SRCA definition: later.' }).expect(422);
    assert.match(refused.text, /id="ind-dedupe-error"/);
    assert.match(refused.text, /name="dedupeRuleText"[^>]*aria-invalid="true"/);
    await form(admin, `/admin/projects/indicators/${id}`, { ...base, definitionText: 'Example meaning written for the test.', dedupeRuleText: 'Each person is counted once a year.' }).expect(303);
    const written = await db('metric_definition_versions').where({ id: (await metric(id)).published_version_id }).first();
    assert.equal(written.dedupe_rule_text, 'Each person is counted once a year.');
    // A caller that leaves the box out keeps the saved rule.
    await metrics.updateIndicator(id, { ...base, definitionText: 'Example meaning, edited.' }, { user: admin });
    const kept = await db('metric_definition_versions').where({ id: (await metric(id)).published_version_id }).first();
    assert.equal(kept.dedupe_rule_text, 'Each person is counted once a year.');
    await metrics.setIndicatorOnWebsite(id, false, { user: admin });
  });
});

describe('Our impact (from the old project-tags tests)', () => {
  test('a published project’s tags are filter chips that work without JavaScript', async () => {
    const t = await tagsService.createTag({ name: `Impact tag ${tick()}` }, { user: admin });
    await db('project_tag_links').insert({ project_id: projectId, tag_id: t.id });
    const all = await request.get('/about/impact').expect(200);
    assert.match(all.text, new RegExp(`href="/about/impact\\?tag=${t.slug}#our-work"`));
    const filtered = await request.get(`/about/impact?tag=${t.slug}`).expect(200);
    assert.match(filtered.text, new RegExp(`data-tag="${t.slug}"[^>]*aria-current="true"`));
    await request.get('/about/impact?tag=no-such-tag').expect(200);
  });
});
