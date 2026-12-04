// "On website" per project indicator (Julian, 2026-12-03; db/migrations/
// 2026-12-05-project-indicator-website.sql): in What workers report each ticked
// indicator has an On website switch (project_indicators.on_website). Off = tracked
// internally only: the project's public page leaves it out of its Results and of its
// field updates' figures. Org-wide totals still count it.
//
// Set-up: one app and database for the file (createTestApp). An admin is signed in with
// signedInCookie() for the form tests; the public tests write projects, indicators and
// approved entries straight to the tables with unique names, like public-progress.test.js.
// Why it matters: an admin who switches an indicator off expects the public never to see
// it on that project, while a form from an older page must not switch everything off.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { staffToday } = await import('../../src/services/checkins.js');

let admin;
let today;
let refs;
let seq = 0;
const ctx = {};

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const form = (url, body) => request.post(url).set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf).type('form').send(body);

// An indicator with a published label; isPublic also approves it for the public site.
async function metric(label, { isPublic = false } = {}) {
  seq += 1;
  const [m] = await db('metric_definitions')
    .insert({ key: `web_ind_${process.pid}_${seq}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: isPublic, approved_at: isPublic ? db.fn.now() : null })
    .returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: m.id, version_no: 1, label, definition_text: `What ${label} means.` }).returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return Number(m.id);
}

function body(overrides = {}) {
  seq += 1;
  return {
    name: `Website indicators ${process.pid}-${seq}`,
    projectTypeId: String(refs.type.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki',
    status: 'active',
    startDate: today,
    teamSent: '1',
    indicatorsSent: '1',
    ...overrides,
  };
}

async function newProject(overrides) {
  const res = await form('/admin/projects', body(overrides));
  assert.equal(res.status, 303, res.text?.slice(0, 300));
  return Number(/(\d+)$/.exec(res.headers.location)[1]);
}

const onWebsite = async (projectId) =>
  Object.fromEntries((await db('project_indicators').where({ project_id: projectId }).select('metric_definition_id', 'on_website')).map((r) => [Number(r.metric_definition_id), r.on_website]));

before(async () => {
  admin = await session(['admin']);
  today = await staffToday();
  refs = {
    type: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
  const users = await db('users')
    .insert([
      { email: `web-field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `web-reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
});

describe('On website switch on the project page', () => {
  test('saves on and off per ticked indicator; a form without the switches keeps what is saved', async () => {
    const a = await metric('Desks delivered');
    const b = await metric('Teacher hours');
    const id = await newProject({ ind: [String(a), String(b)], indWebSent: '1', web: [String(a)] });
    assert.deepEqual(await onWebsite(id), { [a]: true, [b]: false });

    const page = await request.get(`/admin/projects/${id}`).set('Cookie', admin.cookie).expect(200);
    assert.match(page.text, new RegExp(`id="web-${a}" name="web" value="${a}" checked`));
    assert.match(page.text, new RegExp(`id="web-${b}" name="web" value="${b}" data-ind-website`));
    assert.match(page.text, /Not approved for the public site yet/);

    // An older page (no indWebSent) changes nothing about the switches.
    let fresh = await db('projects').where({ id }).first();
    let res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(a), String(b)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await onWebsite(id), { [a]: true, [b]: false });

    // Flip both, and it is audited.
    fresh = await db('projects').where({ id }).first();
    res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(a), String(b)], indWebSent: '1', web: [String(b)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await onWebsite(id), { [a]: false, [b]: true });
    const audit = await db('audit_log').where({ action: 'project.update', entity_id: String(id) }).orderBy('id', 'desc').first('after');
    assert.deepEqual(audit.after.indicators, [
      { metricId: a, required: false, onWebsite: false },
      { metricId: b, required: false, onWebsite: true },
    ]);
  });

  test('a new indicator added on the page starts on the website', async () => {
    const id = await newProject({ ind: [], indWebSent: '1', 'newIndLabel-1': `Rain tanks ${randomBytes(3).toString('hex')}`, 'newIndUnit-1': 'tanks' });
    assert.deepEqual(Object.values(await onWebsite(id)), [true]);
  });
});

describe('the public project page', () => {
  test('leaves out an indicator switched off, in Results and in the field updates', async () => {
    const shown = await metric(`Families with water ${randomBytes(3).toString('hex')}`, { isPublic: true });
    const hidden = await metric(`Internal cost check ${randomBytes(3).toString('hex')}`, { isPublic: true });
    const labels = await db('metric_definition_versions').whereIn('metric_definition_id', [shown, hidden]).select('metric_definition_id', 'label');
    const label = Object.fromEntries(labels.map((l) => [Number(l.metric_definition_id), l.label]));
    const slug = `web-ind-${randomBytes(4).toString('hex')}`;
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const focus = await db('focus_areas').where({ key: 'water' }).first('id');
    const [p] = await db('projects')
      .insert({ slug, name: `Project ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: refs.province.id, area_label: 'Auki', status: 'active', start_date: '2026-01-05', is_published: true })
      .returning('id');
    await db('project_indicators').insert([
      { project_id: p.id, metric_definition_id: shown, sort_order: 10 },
      { project_id: p.id, metric_definition_id: hidden, sort_order: 20 },
    ]);
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId,
      project_id: p.id,
      entry_type: 'visit',
      submitted_by: ctx.fieldUser,
      device_created_at: new Date(),
      visit_date: '2026-03-10',
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: ctx.reviewer,
      reviewed_at: new Date(),
      client_app_version: 'test',
    });
    await db('field_metric_values').insert([
      { report_id: reportId, metric_definition_id: shown, value: 12 },
      { report_id: reportId, metric_definition_id: hidden, value: 345 },
    ]);

    let page = await request.get(`/projects/${slug}`).expect(200);
    assert.ok(page.text.includes(label[shown]), 'both show while on');
    assert.ok(page.text.includes(label[hidden]), 'both show while on');

    await db('project_indicators').where({ project_id: p.id, metric_definition_id: hidden }).update({ on_website: false });
    page = await request.get(`/projects/${slug}`).expect(200);
    assert.ok(page.text.includes(label[shown]), 'the other one still shows');
    assert.ok(!page.text.includes(label[hidden]), 'the internal one is nowhere on the page');
    assert.ok(!page.text.includes('345'), 'nor its number');
  });
});

// Review follow-ups after the deploy (DECISIONS §158).
describe('follow-ups', () => {
  test('a business page leaves out a figure its project switched off', async () => {
    const employees = await db('metric_definitions').where({ key: 'employees' }).first('id');
    assert.ok(employees, 'the seed has the employees indicator');
    const slug = `web-biz-${randomBytes(4).toString('hex')}`;
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const focus = await db('focus_areas').orderBy('id').first('id');
    const [p] = await db('projects')
      .insert({ slug, name: `Business ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: refs.province.id, area_label: 'Auki', status: 'active', start_date: '2026-01-05', is_published: true })
      .returning('id');
    await db('business_profiles').insert({ project_id: p.id, slug, started_on: '2026-01-05', is_published: true });
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: p.id, entry_type: 'visit', submitted_by: ctx.fieldUser, device_created_at: new Date(), visit_date: '2026-03-10',
      gps_status: 'skipped', status: 'approved', reviewed_by: ctx.reviewer, reviewed_at: new Date(), client_app_version: 'test',
    });
    await db('field_metric_values').insert({ report_id: reportId, metric_definition_id: employees.id, value: 4731 });

    let page = await request.get(`/our-businesses/${slug}`).expect(200);
    assert.ok(page.text.includes('4,731') || page.text.includes('4731'), 'shown while on');
    await db('project_indicators').insert({ project_id: p.id, metric_definition_id: employees.id, sort_order: 10, on_website: false });
    page = await request.get(`/our-businesses/${slug}`).expect(200);
    assert.ok(!page.text.includes('4,731') && !page.text.includes('4731'), 'hidden once switched off');
  });

  test('the project page Save takes more than 300 fields; other forms still stop at 300', async () => {
    const extra = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`pad${i}`, 'x']));
    const res = await form('/admin/projects', body(extra));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    const other = await form('/admin/projects/bulk', extra);
    assert.equal(other.status, 413);
  });
});
