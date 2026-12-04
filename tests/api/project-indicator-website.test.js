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

// A figure on a page: its formatted form ("98,765") or the bare number standing alone.
// Never a bare includes() of digits: a random nonce or hex id in the page can contain
// them (the "345" check failed about once in many runs).
const showsNumber = (text, n) => text.includes(n.toLocaleString('en-US')) || new RegExp(`(^|[^0-9A-Za-z])${n}([^0-9A-Za-z.,]|$)`).test(text);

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
      { report_id: reportId, metric_definition_id: hidden, value: 7319846 },
    ]);

    let page = await request.get(`/projects/${slug}`).expect(200);
    assert.ok(page.text.includes(label[shown]), 'both show while on');
    assert.ok(page.text.includes(label[hidden]), 'both show while on');

    await db('project_indicators').where({ project_id: p.id, metric_definition_id: hidden }).update({ on_website: false });
    page = await request.get(`/projects/${slug}`).expect(200);
    assert.ok(page.text.includes(label[shown]), 'the other one still shows');
    assert.ok(!page.text.includes(label[hidden]), 'the internal one is nowhere on the page');
    assert.ok(page.text.includes(label[shown]) && !showsNumber(page.text, 7319846), 'nor its number');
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
    assert.ok(showsNumber(page.text, 4731), 'shown while on');
    await db('project_indicators').insert({ project_id: p.id, metric_definition_id: employees.id, sort_order: 10, on_website: false });
    page = await request.get(`/our-businesses/${slug}`).expect(200);
    assert.ok(!showsNumber(page.text, 4731), 'hidden once switched off');
  });

  test('the project page Save takes more than 300 fields; other forms still stop at 300', async () => {
    const extra = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`pad${i}`, 'x']));
    const res = await form('/admin/projects', body(extra));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    const other = await form('/admin/projects/bulk', extra);
    assert.equal(other.status, 413);
  });
});

// DECISIONS §164 (db/migrations/2026-12-07-project-indicator-website-choice.sql): an Off
// website choice outlives unticking. The page posts webRow=<id> for every switch it drew
// (ticked or not) and web=<id> for each one on; an unticked indicator whose switch is off
// is kept in project_indicator_website_off, so its past figures stay off the public page,
// and ticking it again brings it back Off.
describe('Off website is kept when the indicator is unticked (§164)', () => {
  const keptOff = async (projectId) => (await db('project_indicator_website_off').where({ project_id: projectId }).orderBy('metric_definition_id').pluck('metric_definition_id')).map(Number);
  // A Save as the page sends it: every listed indicator's switch (webRow), and web for
  // each one on, which is every switch but the ones in `off`.
  const pageSave = async (id, { ind, off }) => {
    const fresh = await db('projects').where({ id }).first();
    const all = (await db('metric_definitions').whereNull('retired_at').pluck('id')).map(Number);
    const web = all.filter((m) => !off.includes(m));
    const res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: ind.map(String), indWebSent: '1', webRow: all.map(String), web: web.map(String), expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
  };
  // A published project with one approved entry for each indicator.
  async function publishedWithEntry(ids, values) {
    const id = await newProject({ ind: ids.map(String), indWebSent: '1', web: ids.map(String) });
    await db('projects').where({ id }).update({ is_published: true });
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: id, entry_type: 'visit', submitted_by: ctx.fieldUser, device_created_at: new Date(), visit_date: '2026-03-10',
      gps_status: 'skipped', status: 'approved', reviewed_by: ctx.reviewer, reviewed_at: new Date(), client_app_version: 'test',
    });
    await db('field_metric_values').insert(ids.map((m, i) => ({ report_id: reportId, metric_definition_id: m, value: values[i] })));
    const { slug } = await db('projects').where({ id }).first('slug');
    return { id, slug };
  }
  const publicText = async (slug) => (await request.get(`/projects/${slug}`).expect(200)).text;

  test('unticking an Off indicator keeps its figures off the website; ticking it again brings it back Off', async () => {
    const shownLabel = `Seedlings planted ${randomBytes(3).toString('hex')}`;
    const hiddenLabel = `Internal fuel use ${randomBytes(3).toString('hex')}`;
    const shown = await metric(shownLabel, { isPublic: true });
    const hidden = await metric(hiddenLabel, { isPublic: true });
    const { id, slug } = await publishedWithEntry([shown, hidden], [17, 98765]);
    assert.ok((await publicText(slug)).includes(hiddenLabel), 'shown while on');

    // Switched off while ticked: hidden (§158).
    await pageSave(id, { ind: [shown, hidden], off: [hidden] });
    assert.deepEqual(await onWebsite(id), { [shown]: true, [hidden]: false });
    assert.deepEqual(await keptOff(id), []);

    // Unticked with the switch left off: no row, the choice is kept, still hidden.
    await pageSave(id, { ind: [shown], off: [hidden] });
    assert.deepEqual(await onWebsite(id), { [shown]: true });
    assert.deepEqual(await keptOff(id), [hidden]);
    let text = await publicText(slug);
    assert.ok(text.includes(shownLabel), 'the other one still shows');
    assert.ok(!text.includes(hiddenLabel) && !showsNumber(text, 98765), 'its past figures stay hidden');
    const audit = await db('audit_log').where({ action: 'project.update', entity_id: String(id) }).orderBy('id', 'desc').first('before', 'after');
    assert.deepEqual([audit.before.offWebsiteUnticked, audit.after.offWebsiteUnticked], [[], [hidden]]);

    // The page shows it unticked with On website off (no web-warning any more).
    const page = await request.get(`/admin/projects/${id}`).set('Cookie', admin.cookie).expect(200);
    assert.match(page.text, new RegExp(`id="ind-${hidden}" name="ind" value="${hidden}" data-ind-check`));
    assert.match(page.text, new RegExp(`id="web-${hidden}" name="web" value="${hidden}" data-ind-website`));
    assert.match(page.text, new RegExp(`name="webRow" value="${hidden}"`));
    assert.doesNotMatch(page.text, /data-ind-web-warn/);

    // Ticked again as the page shows it (switch off): back as a row, Off, nothing kept.
    await pageSave(id, { ind: [shown, hidden], off: [hidden] });
    assert.deepEqual(await onWebsite(id), { [shown]: true, [hidden]: false });
    assert.deepEqual(await keptOff(id), []);
    assert.ok(!(await publicText(slug)).includes(hiddenLabel));
  });

  test('switching an unticked indicator on or off is saved; never switched off changes nothing', async () => {
    const label = `Old water tests ${randomBytes(3).toString('hex')}`;
    const m = await metric(label, { isPublic: true });
    const { id, slug } = await publishedWithEntry([m], [4242]);
    // Unticked with its switch on, as the page draws every row: nothing stored.
    await pageSave(id, { ind: [], off: [] });
    assert.deepEqual(await onWebsite(id), {});
    assert.deepEqual(await keptOff(id), []);
    assert.ok((await publicText(slug)).includes(label), 'an unticked indicator with figures still shows, as before');

    // Switched off while unticked: kept off.
    await pageSave(id, { ind: [], off: [m] });
    assert.deepEqual(await keptOff(id), [m]);
    assert.ok(!(await publicText(slug)).includes(label));

    // Switched back on while unticked: shown again.
    await pageSave(id, { ind: [], off: [] });
    assert.deepEqual(await keptOff(id), []);
    assert.ok((await publicText(slug)).includes(label));
  });

  test('typing the name of an indicator kept Off into + Add a new indicator (no JavaScript) brings it back ticked and still Off', async () => {
    const label = `Kept off reused ${randomBytes(3).toString('hex')}`;
    const m = await metric(label, { isPublic: true });
    const { id, slug } = await publishedWithEntry([m], [86421]);
    await pageSave(id, { ind: [m], off: [m] });
    await pageSave(id, { ind: [], off: [m] });
    assert.deepEqual(await keptOff(id), [m]);
    const all = (await db('metric_definitions').whereNull('retired_at').pluck('id')).map(Number);
    const typed = { 'newIndLabel-1': label, 'newIndUnit-1': 'things' };
    // As the page draws it (webRow for every switch, this one off) ...
    let fresh = await db('projects').where({ id }).first();
    let res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [], indWebSent: '1', webRow: all.map(String), web: all.filter((x) => x !== m).map(String), expectedUpdatedAt: fresh.updated_at.toISOString(), ...typed }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await onWebsite(id), { [m]: false });
    assert.deepEqual(await keptOff(id), []);
    assert.ok(!(await publicText(slug)).includes(label), 'still off the website');
    // ... and from a page that did not draw its switch (no webRow): the saved choice holds.
    await pageSave(id, { ind: [], off: [m] });
    fresh = await db('projects').where({ id }).first();
    res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [], indWebSent: '1', web: all.filter((x) => x !== m).map(String), expectedUpdatedAt: fresh.updated_at.toISOString(), ...typed }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await onWebsite(id), { [m]: false });
    assert.ok(!(await publicText(slug)).includes(label));
  });

  test('a page that did not draw a switch (no webRow) never switches an unticked indicator off', async () => {
    const a = await metric(`Fence posts ${randomBytes(3).toString('hex')}`);
    const b = await metric(`Gate hinges ${randomBytes(3).toString('hex')}`);
    const id = await newProject({ ind: [String(a), String(b)], indWebSent: '1', web: [String(a)] });
    assert.deepEqual(await onWebsite(id), { [a]: true, [b]: false });
    // An older page: switches sent (indWebSent) but no webRow. Unticking the Off one keeps it Off;
    // the dozens of other unticked indicators it did not send web for are not touched.
    let fresh = await db('projects').where({ id }).first();
    let res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(a)], indWebSent: '1', web: [String(a)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await keptOff(id), [b]);
    // A page without the switches at all ticks it again: back Off, as remembered.
    fresh = await db('projects').where({ id }).first();
    res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(a), String(b)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await onWebsite(id), { [a]: true, [b]: false });
    assert.deepEqual(await keptOff(id), []);
    // A switch for an indicator that no longer exists (deleted while the page was open),
    // drawn and left off: nothing to keep, and the Save goes through.
    fresh = await db('projects').where({ id }).first();
    res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(a), String(b)], indWebSent: '1', webRow: [String(a), String(b), '987654321'], web: [String(a)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await keptOff(id), []);
  });
});
