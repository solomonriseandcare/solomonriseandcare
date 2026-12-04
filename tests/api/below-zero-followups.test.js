// The minor findings left from the review of c727501 (PR #27; DECISIONS §165):
//   - Data → Indicators marks a project "below 0" when its newest month, quarter or year
//     with an entry is below 0, the figure the website shows, even while its all-time
//     total is not;
//   - the below-0 check (and the review card's project total) counts rows by the views'
//     example rule: an example entry the website hides no longer holds up a real
//     project's total, and a change to such an entry can't take a shown figure below 0;
//   - a refused correction to an approved adjustment quotes the total as it stands
//     ("it has 1"), not the total without the adjustment ("it has −4");
//   - only the CHECK rules a person can meet (§160/§161's sign rules) are 422s at warn
//     level; any other CHECK violation (23514) is our own bug: a 500 logged at error.
//
// Set-up: one app and database for the file (schema.sql + seed.sql). Each test makes its
// own indicator (approved, on the website) and live, published projects, as
// adjustments-below-zero.test.js does; field workers' entries are written straight to
// the tables, approved by a second admin. Tests that switch example data off switch it
// back on in `finally`.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const metrics = await import('../../src/services/metrics.js');
const adjustments = await import('../../src/services/adjustments.js');
const reports = await import('../../src/services/reports.js');
const { errorHandler, EXPECTED_CHECKS } = await import('../../src/middleware/errors.js');

let admin;
let admin2;
let fieldUser;

const tick = () => randomBytes(3).toString('hex');
const reason = 'Counted twice across the November visits.';

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);

async function indicator({ unit = 'people', period, allowsRemovals = false } = {}) {
  const label = `Follow-up things ${tick()}`;
  const out = await metrics.createIndicator({ label, unit, counting: 'running_total' }, { user: admin.user });
  const m = await db('metric_definitions').where({ id: out.id }).first();
  await metrics.updateIndicator(out.id, { label, unit, definitionText: `How many ${unit} SRCA counted, in SRCA’s own words.`, aggregation: m.aggregation }, { user: admin.user });
  await metrics.setIndicatorOnWebsite(out.id, true, { user: admin.user });
  await db('metric_definitions').where({ id: out.id }).update({ ...(period ? { period } : {}), allows_removals: allowsRemovals });
  return { id: out.id, label };
}

async function makeProject() {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const name = `Follow-up project ${tick()}`;
  const [p] = await db('projects')
    .insert({
      slug: `fu-${tick()}`,
      name,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id,
      province_id: (await db('provinces').orderBy('id').first('id')).id,
      area_label: 'Test area',
      public_lat: -9.43,
      public_lon: 159.95,
      status: 'active',
      start_date: '2026-01-01',
      is_published: true,
      is_example: false,
    })
    .returning(['id', 'slug']);
  return { id: Number(p.id), slug: p.slug, name };
}

async function entry(projectId, metricId, value, { date = '2026-11-02', status = 'approved', isExample = false } = {}) {
  const approved = status === 'approved';
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: fieldUser.id,
      device_created_at: new Date(),
      visit_date: date,
      gps_status: 'skipped',
      status,
      reviewed_by: approved ? admin2.id : null,
      reviewed_at: approved ? new Date() : null,
      client_app_version: 'test',
      is_example: isExample,
    })
    .returning('id');
  await db('field_metric_values').insert({ report_id: r.id, metric_definition_id: metricId, value });
  return r.id;
}

async function withExampleDataOff(fn) {
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
  try {
    return await fn();
  } finally {
    await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(true) });
  }
}

before(async () => {
  admin = await session(['admin']);
  admin2 = await session(['admin']);
  fieldUser = await createUser({ roles: ['field'] });
});

describe('Data → Indicators: below 0 in the newest period', () => {
  test('a monthly project at +8 all time but −2 in its newest month is marked below 0', async () => {
    const m = await indicator({ period: 'month', allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 10, { date: '2026-10-05' });
    await entry(p.id, m.id, 3, { date: '2026-11-02' });
    await entry(p.id, m.id, -5, { date: '2026-11-03' });
    // The website's own figure for the project is November's, floored at 0.
    const shown = await db('v_project_results').where({ metric_definition_id: m.id, project_id: p.id }).first('value');
    assert.equal(Number(shown.value), 0);

    const data = await page(admin, `/admin/data?q=${encodeURIComponent(m.label)}`).expect(200);
    assert.match(data.text, new RegExp(`>${p.name}</a></th>\\s*<td class="num">8 people; −2 people for the month from Nov 1, 2026 <span class="badge badge--needs" data-below-zero>below 0</span>`));
    assert.match(data.text, /data-below-zero>1 project below 0<\/span>/);
  });

  test('a monthly project above 0 in its newest month has no mark, and all-time indicators keep the old mark', async () => {
    const m = await indicator({ period: 'month', allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 2, { date: '2026-10-05' });
    await entry(p.id, m.id, -4, { date: '2026-10-06' });
    await entry(p.id, m.id, 3, { date: '2026-11-02' });
    // October is below 0, but the website shows November (3).
    const data = await page(admin, `/admin/data?q=${encodeURIComponent(m.label)}`).expect(200);
    assert.match(data.text, new RegExp(`>${p.name}</a></th>\\s*<td class="num">1 people</td>|>${p.name}</a></th>\\s*<td class="num">1 person</td>`));
    assert.doesNotMatch(data.text, /data-below-zero/);

    const a = await indicator({ allowsRemovals: true });
    const q = await makeProject();
    await entry(q.id, a.id, 6);
    await entry(q.id, a.id, -10);
    const all = await page(admin, `/admin/data?q=${encodeURIComponent(a.label)}`).expect(200);
    assert.match(all.text, new RegExp(`>${q.name}</a></th>\\s*<td class="num">−4 people <span class="badge badge--needs" data-below-zero>below 0</span>`));
  });
});

describe('the below-0 check follows the website’s example rule', () => {
  test('example entries the website hides do not hold up a real project’s total', async () => {
    const m = await indicator();
    const p = await makeProject();
    await entry(p.id, m.id, 5);
    await entry(p.id, m.id, 50, { isExample: true });
    const take = (amount) => adjustments.createAdjustment({ metricId: m.id, projectId: p.id, direction: 'take_off', amount: String(amount), appliesTo: '2026-11-15', reason }, { user: admin.user });
    await withExampleDataOff(async () => {
      await assert.rejects(take(10), { status: 422, code: 'below_zero', message: `That would take ${p.name} below 0 (it has 5).` });
      const pv = await page(admin, `/admin/projects/indicators/${m.id}/adjust/preview?${new URLSearchParams({ projectId: String(p.id), direction: 'take_off', amount: '10', appliesTo: '2026-11-15' })}`).expect(200);
      assert.equal(pv.body.error, `That would take ${p.name} below 0 (it has 5).`);
    });
    // With example data shown, the website counts the 50 too, and so does the check.
    const ok = await take(10);
    assert.ok(ok.id);
  });

  test('approving a field removal is judged on the shown total, and a hidden example entry may be withdrawn', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 5);
    const example = await entry(p.id, m.id, 50, { isExample: true });
    await entry(p.id, m.id, -30, { isExample: true });
    const removal = await entry(p.id, m.id, -8, { status: 'pending_review' });
    await withExampleDataOff(async () => {
      await assert.rejects(reports.approveEntry(removal, { expectedVersion: 1 }, { user: admin2.user }), { status: 422, code: 'below_zero' });
      // The example 50 counts nowhere now, so withdrawing it lowers no shown total.
      await reports.withdrawEntry(example, { reason: 'An example entry, not real.', expectedVersion: 1 }, { user: admin.user });
    });
    assert.equal((await db('field_reports').where({ id: example }).first('status')).status, 'withdrawn');
  });

  test('the review card’s project total leaves out hidden example entries', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 3);
    await entry(p.id, m.id, 40, { isExample: true });
    const removal = await entry(p.id, m.id, -5, { status: 'pending_review' });
    await withExampleDataOff(async () => {
      const card = await page(admin, `/admin/entries/${removal}`).expect(200);
      assert.match(card.text, /Project total: 3 → −2 people after approval <span class="badge badge--needs" data-below-zero>below 0<\/span>/);
    });
    const shown = await page(admin, `/admin/entries/${removal}`).expect(200);
    assert.match(shown.text, /Project total: 43 → 38 people after approval/);
  });
});

describe('a refused correction to an adjustment', () => {
  test('quotes the total as it stands ("it has 1"), not the total without the adjustment', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 10);
    const add = await adjustments.createAdjustment({ metricId: m.id, projectId: p.id, direction: 'add', amount: '5', appliesTo: '2026-11-15', reason }, { user: admin.user });
    await reports.approveEntry(add.id, {}, { user: admin2.user });
    await entry(p.id, m.id, -14);
    const version = (await db('field_reports').where({ id: add.id }).first('version')).version;
    await assert.rejects(reports.staffEdit(add.id, { expectedVersion: version, visitDate: '2026-11-15', note: reason, metrics: { [m.id]: '3' } }, { user: admin.user }), {
      status: 422,
      code: 'below_zero',
      message: `That would take ${p.name} below 0 (it has 1).`,
    });
  });
});

describe('CHECK violations (23514)', () => {
  // The error handler on a fake request and response, with the log level it chose.
  const answer = (err) => {
    const levels = [];
    const log = { warn: () => levels.push('warn'), info: () => levels.push('info'), error: () => levels.push('error') };
    const res = { headersSent: false, statusCode: 0, body: null, status(x) { this.statusCode = x; return this; }, set() { return this; }, json(b) { this.body = b; return this; } };
    errorHandler(err, { originalUrl: '/api/x', id: 'test', log, destroyed: false }, res, () => {});
    return { status: res.statusCode, code: res.body.error.code, message: res.body.error.message, levels };
  };
  const pg = (constraint, message) => Object.assign(new Error(message), { code: '23514', severity: 'ERROR', constraint });

  test('the named rules are 422 at warn level; the sign rule passes its own words on', () => {
    assert.deepEqual([...EXPECTED_CHECKS].sort(), ['field_metric_values_sign_rules', 'metric_definitions_removals_only_when_added_up']);
    assert.deepEqual(answer(pg('field_metric_values_sign_rules', 'insert into "field_metric_values" - An adjustment cannot be 0.')), {
      status: 422, code: 'invalid_input', message: 'An adjustment cannot be 0.', levels: ['warn'],
    });
    assert.deepEqual(answer(pg('metric_definitions_removals_only_when_added_up', 'new row for relation "metric_definitions" violates check constraint')), {
      status: 422, code: 'invalid_input', message: 'Some of the information is not valid.', levels: ['warn'],
    });
  });

  test('any other CHECK (or one with no name) is a 500 logged at error, with nothing from the database passed on', () => {
    for (const name of ['field_reports_self_approval_admin_only', 'projects_slug_format', undefined]) {
      const out = answer(pg(name, 'new row for relation "projects" violates check constraint'));
      assert.deepEqual([out.status, out.code, out.levels], [500, 'server_error', ['error']], String(name));
      assert.doesNotMatch(out.message, /relation|constraint/);
    }
  });

  test('a real request that meets the sign rule through Data → Tables still gets its form back (422)', async () => {
    const m = await indicator();
    const p = await makeProject();
    const r = await entry(p.id, m.id, 10);
    const res = await request
      .post(`/admin/data/field_metric_values/${r},${m.id}`)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrf)
      .type('form')
      .send({ value: '-1' });
    assert.equal(res.status, 422);
    assert.match(res.text, /Numbers cannot be below 0 for this indicator\./);
  });
});
