// Indicator adjustments, admin side (DECISIONS §160; spec docs/specs/admin-adjustments.md):
// the "Adjust an indicator" form and its live preview, the refusals (not added up, a
// percentage, 0, below 0 for all time or for the period, a future date, a short reason,
// a fraction of a whole number), who may (admins only), the adjustment in To review and
// on its entry page with its sign and reason, an admin approving their own, the approved
// figure in v_public_results, the audit row, staff corrections that keep an adjustment to
// one non-zero number, and the "Field workers can record removals" switch.
//
// Set-up: one app and database for the file (schema.sql + seed.sql), one live project
// that is not an example, and fresh indicators made through services/metrics.js. Sessions
// come from signedInCookie (a recent sign-in code, so requireRecentMfa passes). The
// project's approved starting value (10) is written straight to the tables as a field
// worker's entry. Admin actions go through the real routes; a few rules are checked on
// the services directly.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const metrics = await import('../../src/services/metrics.js');
const adjustments = await import('../../src/services/adjustments.js');
const reports = await import('../../src/services/reports.js');

let admin;
let admin2;
let viewer;
let fieldUser;
let projectId;
let projectName;

const tick = () => randomBytes(3).toString('hex');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const flashOf = (html) => /class="toast__text">([^<]*)</.exec(html)?.[1] ?? '';
const today = async () => (await db.raw('select srca_today()::text as d')).rows[0].d;

// A fresh indicator, approved and on the website, with the given counting.
async function indicator({ unit = 'people', counting = 'running_total', period, valueType } = {}) {
  const label = `Adjusted things ${tick()}`;
  const out = await metrics.createIndicator({ label, unit, counting }, { user: admin.user });
  if (period || valueType) await db('metric_definitions').where({ id: out.id }).update({ ...(period ? { period } : {}), ...(valueType ? { value_type: valueType } : {}) });
  const m = await db('metric_definitions').where({ id: out.id }).first();
  await metrics.updateIndicator(out.id, { label, unit, definitionText: `How many ${unit} SRCA counted, in SRCA’s own words.`, aggregation: m.aggregation }, { user: admin.user });
  await metrics.setIndicatorOnWebsite(out.id, true, { user: admin.user });
  return { id: out.id, label };
}

// A field worker's approved entry with one number.
async function approvedValue(metricId, value, visitDate = '2026-11-02') {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: fieldUser.id,
      device_created_at: new Date(),
      visit_date: visitDate,
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: admin2.id,
      reviewed_at: new Date(),
      client_app_version: 'test',
    })
    .returning('id');
  await db('field_metric_values').insert({ report_id: r.id, metric_definition_id: metricId, value });
  return r.id;
}

const adjustUrl = (metricId) => `/admin/projects/indicators/${metricId}/adjust`;
const good = (overrides = {}) => ({ projectId, direction: 'take_off', amount: '4', appliesTo: '2026-11-15', reason: 'Four people were counted twice in November.', ...overrides });

before(async () => {
  admin = await session(['admin']);
  admin2 = await session(['admin']);
  viewer = await session(['viewer']);
  fieldUser = await createUser({ roles: ['field'] });
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  projectName = `Adjusted project ${tick()}`;
  const [p] = await db('projects')
    .insert({
      slug: `adj-${tick()}`,
      name: projectName,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id,
      province_id: (await db('provinces').orderBy('id').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      status: 'active',
      start_date: '2026-01-01',
      is_published: true,
      is_example: false,
    })
    .returning('id');
  projectId = p.id;
});

describe('the form and its preview', () => {
  test('an admin opens the form with the project prefilled and sees the preview', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    const res = await page(admin, `${adjustUrl(m.id)}?project=${projectId}`).expect(200);
    assert.match(res.text, /Adjust “Adjusted things/);
    assert.match(res.text, new RegExp(`<option value="${projectId}" selected>`));
    assert.match(res.text, /data-adjust-preview/);
    assert.match(res.text, /Date it in the month or year where the mistake was/);
    assert.doesNotMatch(res.text, /style=/, 'no inline styles (CSP)');

    const q = new URLSearchParams({ projectId: String(projectId), direction: 'take_off', amount: '4', appliesTo: '2026-11-15' });
    const json = (await page(admin, `${adjustUrl(m.id)}/preview?${q}`).expect(200)).body;
    assert.equal(json.error, null);
    assert.match(json.text, new RegExp(`^${projectName}: 10 → 6 people\\. SRCA total: 10 → 6 \\(after approval\\)\\.$`));
    const tooMuch = (await page(admin, `${adjustUrl(m.id)}/preview?${new URLSearchParams({ ...Object.fromEntries(q), amount: '11' })}`).expect(200)).body;
    assert.match(tooMuch.error, /below 0 \(it has 10\)/);
    const unfinished = (await page(admin, `${adjustUrl(m.id)}/preview?projectId=&direction=take_off&amount=&appliesTo=`).expect(200)).body;
    assert.deepEqual([unfinished.text, unfinished.error], [null, null]);
  });

  test('only admins: a viewer is refused the form, the preview and the save', async () => {
    const m = await indicator();
    await page(viewer, adjustUrl(m.id)).expect(403);
    await page(viewer, `${adjustUrl(m.id)}/preview?projectId=${projectId}`).expect(403);
    await form(viewer, adjustUrl(m.id), good()).expect(403);
    await assert.rejects(adjustments.createAdjustment({ metricId: m.id, ...good() }, { user: viewer.user }), { status: 403 });
    assert.equal(await db('field_reports').where({ entry_type: 'adjustment', submitted_by: viewer.id }).first(), undefined);
  });

  test('the Adjust buttons appear for admins on Data → Indicators and the sources page, not for viewers', async () => {
    const m = await indicator();
    await approvedValue(m.id, 3);
    const data = await page(admin, '/admin/data').expect(200);
    assert.ok(data.text.includes(`href="/admin/projects/indicators/${m.id}/adjust"`), 'indicator row');
    assert.ok(data.text.includes(`href="/admin/projects/indicators/${m.id}/adjust?project=${projectId}"`), 'project row');
    const sources = await page(admin, `/admin/projects/numbers/${m.id}/sources`).expect(200);
    assert.ok(sources.text.includes(`/admin/projects/indicators/${m.id}/adjust`));
    assert.ok(!(await page(viewer, '/admin/data').expect(200)).text.includes(`/admin/projects/indicators/${m.id}/adjust`));
    assert.ok(!(await page(viewer, `/admin/projects/numbers/${m.id}/sources`).expect(200)).text.includes('/adjust'));
    // Not on an indicator that uses the latest entry.
    const latest = await indicator({ counting: 'active_now' });
    await approvedValue(latest.id, 3);
    assert.ok(!(await page(admin, '/admin/data').expect(200)).text.includes(`/admin/projects/indicators/${latest.id}/adjust`));
  });
});

describe('making an adjustment', () => {
  test('it waits in To review with its badge, sign and reason; the admin approves their own; the figure changes', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    const figure = async () => Number((await db('v_public_results').where({ metric_definition_id: m.id }).first())?.value ?? NaN);
    assert.equal(await figure(), 10);

    const res = await form(admin, adjustUrl(m.id), good()).expect(303);
    const id = /\/admin\/entries\/([0-9a-f-]+)$/.exec(res.headers.location)?.[1];
    assert.ok(id, res.headers.location);
    const entryPage = await page(admin, res.headers.location).expect(200);
    assert.equal(flashOf(entryPage.text), 'Adjustment sent for review. It counts once it is approved.');

    const row = await db('field_reports').where({ id }).first();
    assert.equal(row.entry_type, 'adjustment');
    assert.equal(row.status, 'pending_review');
    assert.equal(row.submitted_by, admin.id);
    assert.equal(row.note, good().reason);
    assert.equal(row.gps_status, 'skipped');
    assert.equal(row.client_app_version, 'admin');
    assert.equal(row.visit_date, '2026-11-15');
    const values = await db('field_metric_values').where({ report_id: id });
    assert.deepEqual(values.map((v) => [v.metric_definition_id, Number(v.value)]), [[m.id, -4]]);
    const a = await db('audit_log').where({ action: 'report.adjust', entity_id: id }).first();
    assert.ok(a, 'audit row');
    assert.equal(a.actor_user_id, admin.id);
    assert.equal(a.after.value, -4);
    assert.equal(a.after.reason, good().reason);

    // Not counted until approved.
    assert.equal(await figure(), 10);

    // The entry page: badge, signed amount, reason; no photos or location panels.
    assert.match(entryPage.text, /data-adjustment/);
    assert.match(entryPage.text, />Adjustment</);
    assert.match(entryPage.text, /−4 people/);
    assert.match(entryPage.text, /Four people were counted twice/);
    assert.doesNotMatch(entryPage.text, /id="entry-location-title"/);
    assert.doesNotMatch(entryPage.text, /id="entry-photos-title"/);

    // To review: the card shows the badge, the signed number and the reason.
    const queue = await page(admin2, '/admin/projects/review').expect(200);
    const card = queue.text.slice(queue.text.indexOf(`id="entry-${id}"`));
    assert.ok(card.length > 0);
    assert.match(card.slice(0, 6000), /data-adjustment-badge/);
    assert.match(card.slice(0, 6000), /<b>−4<\/b>/);
    assert.match(card.slice(0, 6000), /Reason for the adjustment/);

    // The admin who made it may approve it (R20, DECISIONS §160 D2): flagged in the audit.
    await form(admin, `/admin/projects/review/${id}/approve`, { expectedVersion: '1' }).expect(303);
    assert.equal((await db('field_reports').where({ id }).first()).status, 'approved');
    const approval = await db('audit_log').where({ action: 'report.approve', entity_id: id }).first();
    assert.equal(approval.after.ownEntry, true);
    assert.equal(await figure(), 6);

    // The sources page lists it with its sign and reason, and the list adds up.
    const sources = await page(admin, `/admin/projects/numbers/${m.id}/sources`).expect(200);
    assert.match(sources.text, /−4 people <span class="badge badge--needs">Adjustment<\/span>/);
    assert.match(sources.text, /Four people were counted twice/);

    // A second adjustment is checked against the approved total including the first.
    const below = await form(admin, adjustUrl(m.id), good({ amount: '7' })).expect(422);
    assert.match(below.text, new RegExp(`That would take ${projectName} below 0 \\(it has 6\\)\\.`));

    // Withdrawing the approved adjustment undoes it.
    await reports.withdrawEntry(id, { reason: 'Made by mistake.' }, { user: admin2.user });
    assert.equal(await figure(), 10);
  });

  test('another admin approves an admin’s adjustment (Add), and it counts', async () => {
    const m = await indicator();
    await approvedValue(m.id, 5);
    const out = await adjustments.createAdjustment({ metricId: m.id, ...good({ direction: 'add', amount: '2' }) }, { user: admin.user });
    assert.equal(out.value, 2);
    await form(admin2, `/admin/projects/review/${out.id}/approve`, { expectedVersion: '1' }).expect(303);
    const r = await db('field_reports').where({ id: out.id }).first();
    assert.equal(r.status, 'approved');
    assert.equal(r.reviewed_by, admin2.id);
    assert.equal(Number((await db('v_public_results').where({ metric_definition_id: m.id }).first()).value), 7);
  });

  test('refusals come back on the form with a 422 and the message under the field', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    const tomorrow = (await db.raw('select (srca_today() + 1)::text as d')).rows[0].d;
    const cases = [
      [{ amount: '11' }, `That would take ${projectName} below 0 (it has 10).`],
      [{ amount: '0' }, 'Enter an amount above 0. Choose Take off to subtract.'],
      [{ amount: '' }, 'Enter the amount.'],
      [{ amount: '1.5' }, 'is counted in whole numbers.'],
      [{ appliesTo: tomorrow }, 'Enter the date it applies to: a date from 2000 up to today.'],
      [{ reason: 'Too short' }, 'Write the reason for the adjustment: at least 10 characters.'],
      [{ projectId: '' }, 'Choose the project.'],
      [{ direction: 'sideways' }, 'Choose Take off or Add.'],
    ];
    for (const [change, message] of cases) {
      const res = await form(admin, adjustUrl(m.id), good(change)).expect(422);
      assert.ok(res.text.includes(message.replace(/’/g, '’')) || res.text.includes(message.replace(/'/g, '&#39;')), `${JSON.stringify(change)}: ${message}`);
      assert.match(res.text, /class="field__error"/);
    }
    assert.equal(await db('field_reports').where({ entry_type: 'adjustment', project_id: projectId }).join('field_metric_values as v', 'v.report_id', 'field_reports.id').where('v.metric_definition_id', m.id).first(), undefined);
  });

  test('the period: below 0 is checked within the month of the Applies to date', async () => {
    const m = await indicator({ period: 'month' });
    await approvedValue(m.id, 8, '2026-10-05');
    await approvedValue(m.id, 2, '2026-11-05');
    const res = await form(admin, adjustUrl(m.id), good({ amount: '3', appliesTo: '2026-11-20' })).expect(422);
    assert.match(res.text, /below 0 \(it has 2 for this month\)/);
    await form(admin, adjustUrl(m.id), good({ amount: '3', appliesTo: '2026-10-20' })).expect(303);
  });

  test('indicators that are not added up, percentages, removed and example ones are refused', async () => {
    const latest = await indicator({ counting: 'active_now' });
    const percent = await indicator({ unit: 'percent' });
    for (const m of [latest, percent]) {
      const res = await page(admin, adjustUrl(m.id)).expect(303);
      assert.equal(res.headers.location, `/admin/projects/indicators/${m.id}`);
      await assert.rejects(adjustments.createAdjustment({ metricId: m.id, ...good() }, { user: admin.user }), {
        status: 422,
        message: 'Adjustments only work for indicators that are added up. For this one, correct the entry or record a new reading.',
      });
    }
    const retired = await indicator();
    await db('metric_definitions').where({ id: retired.id }).update({ retired_at: new Date() });
    await assert.rejects(adjustments.createAdjustment({ metricId: retired.id, ...good() }, { user: admin.user }), { status: 422, message: /was removed/ });
    // The database guards a direct insert too.
    const [r] = await db('field_reports')
      .insert({ project_id: projectId, entry_type: 'adjustment', submitted_by: admin.id, device_created_at: new Date(), visit_date: '2026-11-01', note: 'A direct insert test.', gps_status: 'skipped', client_app_version: 'admin' })
      .returning('id');
    await assert.rejects(db('field_metric_values').insert({ report_id: r.id, metric_definition_id: latest.id, value: -1 }), { code: '23514' });
    await db('field_reports').where({ id: r.id }).del();
  });

  test('a draft or deleted project is refused', async () => {
    const m = await indicator();
    await db('projects').where({ id: projectId }).update({ deleted_at: new Date(), is_published: false });
    try {
      const res = await form(admin, adjustUrl(m.id), good({ direction: 'add' })).expect(422);
      assert.match(res.text, /Recently deleted/);
    } finally {
      await db('projects').where({ id: projectId }).update({ deleted_at: null, is_published: true });
    }
  });
});

describe('correcting an adjustment', () => {
  test('a staff edit keeps one non-zero number and a reason, and may change its sign', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    const { id } = await adjustments.createAdjustment({ metricId: m.id, ...good() }, { user: admin.user });
    const edit = (metricsIn, note = good().reason, expectedVersion = 1) =>
      reports.staffEdit(id, { expectedVersion, visitDate: '2026-11-15', note, metrics: metricsIn }, { user: admin2.user });
    await assert.rejects(edit({ [m.id]: '0' }), { status: 422, message: /cannot be 0/ });
    await assert.rejects(edit({ [m.id]: '' }), { status: 422, message: /exactly one number/ });
    await assert.rejects(edit({ [m.id]: '-3' }, 'short'), { status: 422, message: /reason/ });
    const out = await edit({ [m.id]: '-3' });
    assert.equal(out.changed, true);
    assert.equal(Number((await db('field_metric_values').where({ report_id: id }).first()).value), -3);
    const editPage = await page(admin2, `/admin/entries/${id}/edit`).expect(200);
    assert.match(editPage.text, /Applies to/);
    assert.match(editPage.text, new RegExp(`name="metric-${m.id}" type="number" step=`), 'no min="0" on an adjustment');
  });

  test('a field entry’s number can only go below 0 when its indicator allows removals', async () => {
    const m = await indicator();
    // Another entry keeps the project's total above 0 after the correction (DECISIONS §161).
    await approvedValue(m.id, 10);
    const reportId = await approvedValue(m.id, 5);
    const edit = (v) => reports.staffEdit(reportId, { expectedVersion: 1, visitDate: '2026-11-02', note: null, metrics: { [m.id]: v } }, { user: admin2.user });
    await assert.rejects(edit('-2'), { status: 422, message: 'Numbers cannot be below 0 for this indicator.' });
    await db('metric_definitions').where({ id: m.id }).update({ allows_removals: true });
    assert.equal((await edit('-2')).changed, true);
    const show = await page(admin, `/admin/entries/${reportId}`).expect(200);
    assert.match(show.text, /−2 people <span class="badge badge--needs">Removed<\/span>/);
  });
});

describe('review fixes: the below-0 rule holds for waiting take-offs, approval and corrections', () => {
  test('a waiting take-off reserves its amount: a second take-off of the full total is refused', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    const first = await adjustments.createAdjustment({ metricId: m.id, ...good({ amount: '10' }) }, { user: admin.user });
    await assert.rejects(adjustments.createAdjustment({ metricId: m.id, ...good({ amount: '10' }) }, { user: admin2.user }), { status: 422, code: 'below_zero' });
    // An Add still passes, and the first take-off can still be approved.
    await adjustments.createAdjustment({ metricId: m.id, ...good({ direction: 'add', amount: '1' }) }, { user: admin2.user });
    await reports.approveEntry(first.id, { expectedVersion: 1 }, { user: admin2.user });
    assert.equal((await db('field_reports').where({ id: first.id }).first()).status, 'approved');
  });

  test('approving a take-off checks below 0 again', async () => {
    const m = await indicator();
    const entryId = await approvedValue(m.id, 10);
    const { id } = await adjustments.createAdjustment({ metricId: m.id, ...good({ amount: '8' }) }, { user: admin.user });
    // The field entry is corrected down after the take-off was made.
    await reports.staffEdit(entryId, { expectedVersion: 1, visitDate: '2026-11-02', note: null, metrics: { [m.id]: '5' } }, { user: admin.user });
    await assert.rejects(reports.approveEntry(id, { expectedVersion: 1 }, { user: admin2.user }), { status: 422, code: 'below_zero' });
    assert.equal((await db('field_reports').where({ id }).first()).status, 'pending_review');
  });

  test('correcting an adjustment checks below 0, keeps its indicator and refuses a removed one', async () => {
    const m = await indicator();
    const other = await indicator();
    await approvedValue(m.id, 6);
    await approvedValue(other.id, 1000);
    const { id } = await adjustments.createAdjustment({ metricId: m.id, ...good({ amount: '1' }) }, { user: admin.user });
    await reports.approveEntry(id, { expectedVersion: 1 }, { user: admin.user });
    const edit = (metricsIn, visitDate = '2026-11-15') => reports.staffEdit(id, { expectedVersion: 1, visitDate, note: good().reason, metrics: metricsIn }, { user: admin2.user });
    // "It has" is the total as it stands, this −1 included (DECISIONS §165).
    await assert.rejects(edit({ [m.id]: '-600' }), { status: 422, code: 'below_zero', message: /below 0 \(it has 5\)/ });
    await assert.rejects(edit({ [other.id]: '-600' }), { status: 422, message: /stays on its indicator/ });
    // Its own old value is left out: taking off all 6 is allowed.
    assert.equal((await edit({ [m.id]: '-6' })).changed, true);
    await db('metric_definitions').where({ id: m.id }).update({ retired_at: new Date() });
    await assert.rejects(reports.staffEdit(id, { expectedVersion: 2, visitDate: '2026-11-15', note: good().reason, metrics: { [m.id]: '-5' } }, { user: admin2.user }), {
      status: 422,
      message: /was removed/,
    });
  });

  test('correcting an adjustment needs a recent sign-in code', async () => {
    const m = await indicator();
    await approvedValue(m.id, 6);
    const { id } = await adjustments.createAdjustment({ metricId: m.id, ...good({ amount: '1' }) }, { user: admin.user });
    const stale = await session(['admin']);
    await db('session').whereRaw("sess->>'userId' = ?", [String(stale.id)]).update({ sess: db.raw("jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json", [Date.now() - 60 * 60 * 1000]) });
    const res = await page(stale, `/admin/entries/${id}/edit`).expect(303);
    assert.match(res.headers.location, /^\/mfa\?next=/);
    const post = await form(stale, `/admin/entries/${id}/edit`, { expectedVersion: '1', visitDate: '2026-11-15', note: good().reason, [`metric-${m.id}`]: '-600' }).expect(303);
    assert.match(post.headers.location, /^\/mfa\?next=/);
    assert.equal(Number((await db('field_metric_values').where({ report_id: id }).first()).value), -1);
  });

  test('an indicator with removals below 0 must stay added up', async () => {
    const m = await indicator();
    await db('metric_definitions').where({ id: m.id }).update({ allows_removals: true });
    await approvedValue(m.id, 10);
    await approvedValue(m.id, -2);
    await assert.rejects(
      metrics.updateIndicator(m.id, { label: m.label, unit: 'people', definitionText: 'How many people SRCA counted, in SRCA’s own words.', aggregation: 'max' }, { user: admin.user }),
      { status: 422, code: 'has_removals' },
    );
  });
});

describe('the "Field workers can record removals" switch', () => {
  test('offered for an added-up, non-percent indicator; turning it on keeps approval; leaving add up turns it off', async () => {
    const m = await indicator();
    const ind = await page(admin, `/admin/projects/indicators/${m.id}`).expect(200);
    assert.match(ind.text, /Field workers can record removals \(minus numbers\)/);
    const base = { label: m.label, unit: 'people', definitionText: 'How many people SRCA counted, in SRCA’s own words.', aggregation: 'sum', period: 'all_time', allowsRemovalsShown: '1' };
    await form(admin, `/admin/projects/indicators/${m.id}`, { ...base, allowsRemovals: '1' }).expect(303);
    let row = await db('metric_definitions').where({ id: m.id }).first();
    assert.equal(row.allows_removals, true);
    assert.ok(row.approved_at, 'approval kept');
    assert.equal((await metrics.getIndicator(m.id)).allowsRemovals, true);
    assert.ok((await metrics.listIndicators()).find((i) => i.id === m.id).allowsRemovals);
    // A form without the box keeps it.
    await form(admin, `/admin/projects/indicators/${m.id}`, { ...base, allowsRemovalsShown: '' }).expect(303);
    assert.equal((await db('metric_definitions').where({ id: m.id }).first()).allows_removals, true);
    // Viewers see it read-only.
    assert.match((await page(viewer, `/admin/projects/indicators/${m.id}`).expect(200)).text, /Field workers can record removals<\/dt><dd>Yes/);
    // Changing to Latest turns it off in the same save, and the flash says so.
    await form(admin, `/admin/projects/indicators/${m.id}`, { ...base, aggregation: 'latest', allowsRemovals: '1' }).expect(303);
    row = await db('metric_definitions').where({ id: m.id }).first();
    assert.equal(row.allows_removals, false);
    assert.equal(row.aggregation, 'latest');
    const tags = await page(admin, '/admin/projects/tags').expect(200);
    assert.match(flashOf(tags.text), /Field workers can no longer record removals/);
    // Not offered now.
    assert.doesNotMatch((await page(admin, `/admin/projects/indicators/${m.id}`).expect(200)).text, /name="allowsRemovals"/);
  });

  test('an indicator with adjustments must stay added up', async () => {
    const m = await indicator();
    await approvedValue(m.id, 10);
    await adjustments.createAdjustment({ metricId: m.id, ...good() }, { user: admin.user });
    await assert.rejects(
      metrics.updateIndicator(m.id, { label: m.label, unit: 'people', definitionText: 'How many people SRCA counted, in SRCA’s own words.', aggregation: 'latest' }, { user: admin.user }),
      { status: 422, code: 'has_adjustments' },
    );
  });

  test('createIndicator and Data → Tables keep it only for a running total that is not a percent', async () => {
    const a = await metrics.createIndicator({ label: `Removable ${tick()}`, unit: 'stations', allowsRemovals: true }, { user: admin.user });
    assert.equal(a.allowsRemovals, true);
    const b = await metrics.createIndicator({ label: `Not removable ${tick()}`, unit: 'stations', counting: 'active_now', allowsRemovals: true }, { user: admin.user });
    assert.equal(b.allowsRemovals, false);
    const c = await metrics.createIndicator({ label: `Percent ${tick()}`, unit: 'percent', allowsRemovals: true }, { user: admin.user });
    assert.equal(c.allowsRemovals, false);
    const row = await db('metric_definitions').where({ id: a.id }).first();
    const settings = { unit: row.unit, valueType: row.value_type, currency: row.currency, aggregation: 'max', period: row.period, pillarId: null, isPublic: false };
    const out = await metrics.updateMetricSettings(a.id, settings, { user: admin.user });
    assert.equal(out.removalsTurnedOff, true);
    assert.equal((await db('metric_definitions').where({ id: a.id }).first()).allows_removals, false);
  });
});

test('today on the staff clock is the latest Applies to date', async () => {
  const m = await indicator();
  await approvedValue(m.id, 1);
  await form(admin, adjustUrl(m.id), good({ direction: 'add', amount: '1', appliesTo: await today() })).expect(303);
});
