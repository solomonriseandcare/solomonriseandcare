// The review fixes to indicator adjustments and field removals (DECISIONS §161):
//   - no path in the admin site lowers a project's total for an indicator below 0:
//     withdrawing an entry, correcting an approved entry down (or moving its date out of
//     the period) and approving a field worker's "Removed / lost" number are refused, as
//     adjustments already were; a change that raises the total (an Add, a withdrawn or
//     smaller removal) always goes through, even while the project is below 0;
//   - a project below 0 shows its signed total with a "below 0" mark on Data →
//     Indicators, "Where does this number come from?" and the review card;
//   - the Adjust preview says what the website will show: each project floored at 0
//     (the SRCA total "1,485 → 1,042", not 1,041), a project needs an entry to count (so
//     one without is refused), and a monthly figure counts only the newest month shown,
//     the project's own for its figure and SRCA's for the total. Each preview is checked
//     against v_project_results and v_public_results after the adjustment is approved;
//   - the small ones: Data → Tables answers a refused number with its form (422), not a
//     500; "Keep the phone's version" with a minus number the indicator no longer allows
//     is a 422, and so is the database's own sign rule (23514); a public update card
//     shows a removal as "2 … Removed", never "-2".
//
// Set-up: one app and database for the file (schema.sql + seed.sql). Each test makes its
// own indicators (through services/metrics.js, approved and on the website) and live,
// published projects, so its totals are its own. Entries are written straight to the
// tables as a field worker's, approved by another admin; a minus number needs an
// indicator that allows removals (the trigger field_metric_values_sign_rules). Admin
// actions go through the services and the real routes (signedInCookie: a recent
// sign-in code).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const metrics = await import('../../src/services/metrics.js');
const adjustments = await import('../../src/services/adjustments.js');
const reports = await import('../../src/services/reports.js');
const { currentSnapshot } = await import('../../src/services/sync.js');
const { errorHandler } = await import('../../src/middleware/errors.js');

let admin;
let admin2;
let fieldUser;

const tick = () => randomBytes(3).toString('hex');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const flashOf = (html) => /class="toast__text">([^<]*)</.exec(html)?.[1] ?? '';
const adjustUrl = (metricId) => `/admin/projects/indicators/${metricId}/adjust`;
const reason = 'Counted twice across the November visits.';

/** A fresh indicator, approved and on the website: a running total in `unit`. */
async function indicator({ unit = 'people', period, allowsRemovals = false } = {}) {
  const label = `Below zero things ${tick()}`;
  const out = await metrics.createIndicator({ label, unit, counting: 'running_total' }, { user: admin.user });
  const m = await db('metric_definitions').where({ id: out.id }).first();
  await metrics.updateIndicator(out.id, { label, unit, definitionText: `How many ${unit} SRCA counted, in SRCA’s own words.`, aggregation: m.aggregation }, { user: admin.user });
  await metrics.setIndicatorOnWebsite(out.id, true, { user: admin.user });
  await db('metric_definitions')
    .where({ id: out.id })
    .update({ ...(period ? { period } : {}), allows_removals: allowsRemovals });
  return { id: out.id, label };
}

/** A live, published, real project. */
async function makeProject() {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const name = `Below zero project ${tick()}`;
  const [p] = await db('projects')
    .insert({
      slug: `bz-${tick()}`,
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

/** A field worker's entry with one number: approved (by another admin) unless told otherwise. */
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

const statusOf = async (id) => (await db('field_reports').where({ id }).first('status')).status;

/** The live preview's JSON for these form values. */
async function preview(metricId, values) {
  const q = new URLSearchParams({ direction: 'take_off', appliesTo: '2026-11-15', ...values, projectId: String(values.projectId) });
  return (await page(admin, `${adjustUrl(metricId)}/preview?${q}`).expect(200)).body;
}

/** Make an adjustment and have another admin approve it. */
async function adjustAndApprove(metricId, projectId, direction, amount, appliesTo) {
  const out = await adjustments.createAdjustment({ metricId, projectId, direction, amount: String(amount), appliesTo, reason }, { user: admin.user });
  await reports.approveEntry(out.id, { expectedVersion: 1 }, { user: admin2.user });
  return out;
}

/** What the website shows: the project's figure (v_project_results) and SRCA's total (v_public_results). */
async function views(metricId, projectId) {
  const p = await db('v_project_results').where({ metric_definition_id: metricId, project_id: projectId }).first('value');
  const s = await db('v_public_results').where({ metric_definition_id: metricId }).first('value');
  return { project: p ? Number(p.value) : null, srca: s?.value == null ? null : Number(s.value) };
}

before(async () => {
  admin = await session(['admin']);
  admin2 = await session(['admin']);
  fieldUser = await createUser({ roles: ['field'] });
});

describe('MAJOR 1: no admin path takes a project below 0', () => {
  test('withdrawing an entry a removal relies on is refused; withdrawing the removal first works', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    const base = await entry(p.id, m.id, 10);
    const removal = await entry(p.id, m.id, -6);
    const withdraw = (id, version = 1) => reports.withdrawEntry(id, { reason: 'Counted at the wrong project.', expectedVersion: version }, { user: admin.user });
    await assert.rejects(withdraw(base), {
      status: 422,
      code: 'below_zero',
      message: `That would take ${m.label} for ${p.name} below 0 (4 → −6 people). Withdraw or correct the removals and take-offs that rely on it first.`,
    });
    assert.equal(await statusOf(base), 'approved');

    // The entry page and Data → Tables answer with the message, not a 500.
    const res = await form(admin, `/admin/entries/${base}/withdraw`, { reason: 'Counted at the wrong project.', expectedVersion: '1' }).expect(303);
    assert.match(flashOf((await page(admin, res.headers.location).expect(200)).text), /below 0 \(4 → −6 people\)/);
    const tables = await form(admin, `/admin/data/field_reports/${base}/delete`, { reason: 'Counted at the wrong project.' }).expect(422);
    assert.match(tables.text, /below 0 \(4 → −6 people\)/);
    assert.equal(await statusOf(base), 'approved');

    // Withdrawing the removal raises the total, so it goes through; then the entry may go.
    await withdraw(removal);
    await withdraw(base);
    assert.equal(await statusOf(base), 'withdrawn');
  });

  test('correcting an approved entry down, or moving it out of its month, is refused below 0; to exactly 0 is fine', async () => {
    const m = await indicator({ allowsRemovals: true, period: 'month' });
    const p = await makeProject();
    const base = await entry(p.id, m.id, 10, { date: '2026-11-02' });
    await entry(p.id, m.id, -6, { date: '2026-11-10' });
    const edit = (value, visitDate = '2026-11-02') => reports.staffEdit(base, { expectedVersion: 1, visitDate, note: null, metrics: { [m.id]: value } }, { user: admin.user });
    await assert.rejects(edit('4'), { status: 422, code: 'below_zero', message: /below 0 \(4 → −2 people\)\.$/ });
    // Moving it to October leaves November at −6.
    await assert.rejects(edit('10', '2026-10-20'), { status: 422, code: 'below_zero', message: /below 0 \(4 → −6 people for the month from Sun, Nov 1, 2026\)/ });
    // The correction form shows it under the number.
    await assert.rejects(edit('4'), (err) => {
      assert.deepEqual(Object.keys(err.details.fields), [`metric-${m.id}`]);
      return true;
    });
    assert.equal((await edit('6')).changed, true);
    assert.equal((await db('field_metric_values').where({ report_id: base }).first('value')).value, '6');
  });

  test('approving a field worker’s removal is refused when it would take the project below 0', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 5);
    const big = await entry(p.id, m.id, -6, { status: 'pending_review' });
    await assert.rejects(reports.approveEntry(big, { expectedVersion: 1 }, { user: admin.user }), {
      status: 422,
      code: 'below_zero',
      message: `That would take ${m.label} for ${p.name} below 0 (5 → −1 people). Send it back, or correct its number, before approving.`,
    });
    assert.equal(await statusOf(big), 'pending_review');

    // The review card shows the project's total before and after, marked below 0.
    const list = await page(admin, `/admin/projects/review?project=${p.id}`).expect(200);
    assert.match(list.text, /Project total: 5 → −1 people after approval <span class="badge badge--needs" data-below-zero>below 0<\/span>/);
    // Its Approve button comes back with the reason.
    const res = await form(admin, `/admin/projects/review/${big}/approve`, { expectedVersion: '1', back: '/admin/projects/review' }).expect(303);
    assert.match(flashOf((await page(admin, res.headers.location).expect(200)).text), /below 0 \(5 → −1 people\)/);

    // A removal of exactly what is there is approved.
    const fits = await entry(p.id, m.id, -5, { status: 'pending_review' });
    await reports.approveEntry(fits, { expectedVersion: 1 }, { user: admin.user });
    assert.equal(await statusOf(fits), 'approved');
  });

  test('a project already below 0: an Add is never refused, a take-off is, and raising a removal or withdrawing it repairs it', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 6);
    // −4, as a phone's Fix of the 6 (back to waiting) and its re-approval could leave it.
    const removal = await entry(p.id, m.id, -10);

    const pv = await preview(m.id, { projectId: p.id, direction: 'add', amount: '2' });
    assert.equal(pv.error, null);
    assert.equal(pv.text, `${p.name}: 0 → 0 people. SRCA total: 0 → 0 (after approval).`);
    assert.equal(pv.note, `${p.name} is below 0 (−4 people); the website shows 0.`);
    await adjustAndApprove(m.id, p.id, 'add', 2, '2026-11-15');
    await assert.rejects(adjustments.createAdjustment({ metricId: m.id, projectId: p.id, direction: 'take_off', amount: '1', appliesTo: '2026-11-15', reason }, { user: admin.user }), {
      status: 422,
      code: 'below_zero',
      message: `That would take ${p.name} below 0 (it has −2).`,
    });

    // Smaller removal: −2 → −1, a raise.
    assert.equal((await reports.staffEdit(removal, { expectedVersion: 1, visitDate: '2026-11-02', note: null, metrics: { [m.id]: '-9' } }, { user: admin.user })).changed, true);
    await reports.withdrawEntry(removal, { reason: 'The removal was counted twice.', expectedVersion: 2 }, { user: admin.user });
    assert.deepEqual(await views(m.id, p.id), { project: 8, srca: 8 });
  });

  test('Data → Indicators, the sources page and the entry’s card show the signed total and “below 0”', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 6);
    const removal = await entry(p.id, m.id, -10);

    const data = await page(admin, '/admin/data').expect(200);
    assert.match(data.text, new RegExp(`>${p.name}</a></th>\\s*<td class="num">−4 people <span class="badge badge--needs" data-below-zero>below 0</span>`));
    assert.match(data.text, /data-below-zero>1 project below 0<\/span> <span class="muted">\(counted as 0\)<\/span>/);

    const own = await page(admin, `/admin/projects/numbers/${m.id}/sources?projectId=${p.id}`).expect(200);
    assert.match(own.text, /data-below-zero>[\s\S]*The entries below add up to −4 people, so the website shows 0\./);
    const all = await page(admin, `/admin/projects/numbers/${m.id}/sources`).expect(200);
    assert.match(all.text, new RegExp(`Counted as 0 in this figure: ${p.name} \\(−4 people\\)\\.`));

    const card = await page(admin, `/admin/entries/${removal}`).expect(200);
    assert.match(card.text, /Project total: −4 people <span class="badge badge--needs" data-below-zero>below 0<\/span>/);
    // An ordinary card on a project at or above 0 has no total line.
    const q = await makeProject();
    const plain = await entry(q.id, m.id, 3);
    assert.doesNotMatch((await page(admin, `/admin/entries/${plain}`).expect(200)).text, /data-project-total/);
  });
});

describe('MAJOR 2: the Adjust preview says what the website will show', () => {
  test('SRCA’s total floors each project: 1,485 → 1,042 when a take-off would take one below 0', async () => {
    const m = await indicator();
    const a = await makeProject();
    const b = await makeProject();
    await entry(a.id, m.id, 443);
    await entry(b.id, m.id, 1042);
    assert.deepEqual(await views(m.id, a.id), { project: 443, srca: 1485 });
    const pv = await preview(m.id, { projectId: a.id, amount: '444' });
    assert.equal(pv.text, `${a.name}: 443 → 0 people. SRCA total: 1,485 → 1,042 (after approval).`);
    assert.equal(pv.error, `That would take ${a.name} below 0 (it has 443).`);
    // A take-off that fits: the views after approval are the preview's "after".
    const ok = await preview(m.id, { projectId: a.id, amount: '43' });
    assert.equal(ok.text, `${a.name}: 443 → 400 people. SRCA total: 1,485 → 1,442 (after approval).`);
    await adjustAndApprove(m.id, a.id, 'take_off', 43, '2026-11-15');
    assert.deepEqual(await views(m.id, a.id), { project: 400, srca: 1442 });
  });

  test('a project with no approved entry for the indicator can’t be adjusted: nothing would count', async () => {
    const m = await indicator();
    const alpha = await makeProject();
    const echo = await makeProject();
    await entry(alpha.id, m.id, 600);
    await entry(echo.id, m.id, 40, { status: 'pending_review' });
    const message = `${echo.name} has no approved entry for ${m.label} yet, so an adjustment would not count. Adjust it once an entry is approved.`;
    assert.deepEqual(await preview(m.id, { projectId: echo.id, direction: 'add', amount: '40' }), { text: null, error: message, field: 'projectId' });
    await assert.rejects(adjustments.createAdjustment({ metricId: m.id, projectId: echo.id, direction: 'add', amount: '40', appliesTo: '2026-11-15', reason }, { user: admin.user }), {
      status: 422,
      code: 'no_entry',
      message,
    });
    const res = await form(admin, adjustUrl(m.id), { projectId: String(echo.id), direction: 'add', amount: '40', appliesTo: '2026-11-15', reason }).expect(422);
    assert.ok(res.text.includes(message.replace(/’/g, '’')), 'the refusal is on the form');
    assert.equal(await db('field_reports').where({ project_id: echo.id, entry_type: 'adjustment' }).first(), undefined);
    assert.deepEqual(await views(m.id, alpha.id), { project: 600, srca: 600 });
  });

  test('monthly: the preview follows the month each figure shows, and says when it changes nothing now', async () => {
    const m = await indicator({ unit: 'hours', period: 'month' });
    const alpha = await makeProject();
    const bravo = await makeProject();
    await entry(alpha.id, m.id, 30, { date: '2026-10-05' });
    await entry(bravo.id, m.id, 7, { date: '2026-11-05' });
    assert.deepEqual(await views(m.id, alpha.id), { project: 30, srca: 7 });

    // October on Alpha: its own figure shows October; SRCA's total shows November.
    let pv = await preview(m.id, { projectId: alpha.id, amount: '6', appliesTo: '2026-10-20' });
    assert.deepEqual([pv.text, pv.note, pv.error], [`${alpha.name} for the month from Thu, Oct 1, 2026: 30 → 24 hours. SRCA total: 7 → 7 (after approval).`, null, null]);
    await adjustAndApprove(m.id, alpha.id, 'take_off', 6, '2026-10-20');
    assert.deepEqual(await views(m.id, alpha.id), { project: 24, srca: 7 });

    // November on Alpha: not shown yet; it counts once a November entry is approved.
    pv = await preview(m.id, { projectId: alpha.id, direction: 'add', amount: '5', appliesTo: '2026-11-20' });
    assert.equal(pv.text, `${alpha.name} for the month from Thu, Oct 1, 2026: 24 hours, no change. SRCA total: 7 → 7 (after approval).`);
    assert.equal(pv.note, `The website shows ${alpha.name} for the month from Thu, Oct 1, 2026. This counts there once an entry dated in the month from Sun, Nov 1, 2026 is approved.`);
    const made = await adjustAndApprove(m.id, alpha.id, 'add', 5, '2026-11-20');
    assert.equal(made.note, pv.note, 'the confirmation says it too');
    assert.deepEqual(await views(m.id, alpha.id), { project: 24, srca: 7 });
    await entry(alpha.id, m.id, 3, { date: '2026-11-25' });
    assert.deepEqual(await views(m.id, alpha.id), { project: 8, srca: 15 });

    // September on Alpha: an earlier month never shows on the website.
    pv = await preview(m.id, { projectId: alpha.id, direction: 'add', amount: '5', appliesTo: '2026-09-20' });
    assert.equal(pv.text, `${alpha.name} for the month from Sun, Nov 1, 2026: 8 hours, no change. SRCA total: 15 → 15 (after approval).`);
    assert.match(pv.note, /an adjustment dated in an earlier month changes no website figure\. It still counts in Data → Indicators\.$/);

    // The form's success message carries the note.
    const res = await form(admin, adjustUrl(m.id), { projectId: String(alpha.id), direction: 'add', amount: '1', appliesTo: '2026-09-20', reason }).expect(303);
    assert.match(flashOf((await page(admin, res.headers.location).expect(200)).text), /Adjustment sent for review\. It counts once it is approved\. The website shows/);
  });

  test('example rows the website hides are not in the preview either', async () => {
    const m = await indicator();
    const p = await makeProject();
    await entry(p.id, m.id, 5);
    await entry(p.id, m.id, 50, { isExample: true });
    await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
    try {
      assert.deepEqual(await views(m.id, p.id), { project: 5, srca: 5 });
      const pv = await preview(m.id, { projectId: p.id, amount: '2' });
      assert.equal(pv.text, `${p.name}: 5 → 3 people. SRCA total: 5 → 3 (after approval).`);
    } finally {
      await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(true) });
    }
  });
});

describe('minor fixes', () => {
  test('Data → Tables answers a refused number with its form (422), never a 500', async () => {
    const m = await indicator();
    const p = await makeProject();
    const r = await entry(p.id, m.id, 10);
    const minus = await form(admin, `/admin/data/field_metric_values/${r},${m.id}`, { value: '-1' }).expect(422);
    assert.match(minus.text, /Numbers cannot be below 0 for this indicator\./);
    const fraction = await form(admin, `/admin/data/field_metric_values/${r},${m.id}`, { value: '1.5' }).expect(422);
    assert.match(fraction.text, /is counted in whole numbers\./);
    const adj = await adjustments.createAdjustment({ metricId: m.id, projectId: p.id, direction: 'take_off', amount: '1', appliesTo: '2026-11-15', reason }, { user: admin.user });
    const zero = await form(admin, `/admin/data/field_metric_values/${adj.id},${m.id}`, { value: '0' }).expect(422);
    assert.match(zero.text, /An adjustment cannot be 0\. Withdraw it instead\./);
    assert.equal((await db('field_metric_values').where({ report_id: r }).first('value')).value, '10');
  });

  test('“Keep the phone’s version” with a minus number the indicator no longer allows is a 422, not a 500', async () => {
    const m = await indicator({ allowsRemovals: true });
    const p = await makeProject();
    const r = await entry(p.id, m.id, 3, { status: 'pending_review' });
    const snapshot = { ...(await currentSnapshot(db, r)), metrics: { [m.id]: -2 } };
    const [rev] = await db('field_report_revisions')
      .insert({ report_id: r, version: 2, source: 'device', base_version: 0, snapshot, is_conflict: true, created_by: fieldUser.id })
      .returning('id');
    await db('metric_definitions').where({ id: m.id }).update({ allows_removals: false });
    const message = `The phone’s version has a number below 0 for ${m.label}, which no longer allows removals. Keep the current version, or switch on “Field workers can record removals” for ${m.label} first.`;
    await assert.rejects(reports.resolveConflict(r, rev.id, 'phone', { user: admin.user }), { status: 422, code: 'below_zero', message });
    const res = await form(admin, `/admin/entries/${r}/conflicts/${rev.id}`, { keep: 'phone' }).expect(303);
    assert.equal(flashOf((await page(admin, res.headers.location).expect(200)).text), message);
    assert.equal((await db('field_report_revisions').where({ id: rev.id }).first()).resolution, null);
    // With removals back on, it is kept.
    await db('metric_definitions').where({ id: m.id }).update({ allows_removals: true });
    assert.equal((await reports.resolveConflict(r, rev.id, 'phone', { user: admin.user })).kept, 'phone');
  });

  test('the database’s own sign rule (23514) is answered 422 with its words; another CHECK is a 500 that passes nothing on', () => {
    const answer = (err) => {
      const res = { headersSent: false, statusCode: 0, body: null, status(s) { this.statusCode = s; return this; }, set() { return this; }, json(b) { this.body = b; return this; } };
      const quiet = { warn() {}, info() {}, error() {} };
      errorHandler(err, { originalUrl: '/api/x', id: 'test', log: quiet, destroyed: false }, res, () => {});
      return [res.statusCode, res.body.error.code, res.body.error.message];
    };
    const pg = (constraint, message) => Object.assign(new Error(message), { code: '23514', severity: 'ERROR', constraint });
    assert.deepEqual(answer(pg('field_metric_values_sign_rules', 'insert into "field_metric_values" ("value") values ($1) - Numbers cannot be below 0 for this indicator.')), [
      422,
      'invalid_input',
      'Numbers cannot be below 0 for this indicator.',
    ]);
    // Only the named rules a person can meet are 422s (DECISIONS §165); any other CHECK is
    // our own bug, so a 500 with the generic text.
    assert.deepEqual(answer(pg('projects_slug_format', 'new row for relation "projects" violates check constraint "projects_slug_format"')), [500, 'server_error', 'Something went wrong on our side. Please try again.']);
  });

  test('a public update card shows a removal as “2 … Removed”, never a bare “-2”', async () => {
    const m = await indicator({ unit: 'stations', allowsRemovals: true });
    const p = await makeProject();
    await entry(p.id, m.id, 5, { date: '2026-11-01' });
    await entry(p.id, m.id, -2, { date: '2026-11-03' });
    const html = (await request.get(`/projects/${p.slug}`).expect(200)).text;
    assert.match(html, new RegExp(`update-card__number">2</span> <span class="update-card__unit">stations</span> <span class="update-card__label">${m.label}</span> <span[^>]*class="badge"[^>]*>Removed</span>`));
    assert.match(html, new RegExp(`update-card__number">5</span> <span class="update-card__unit">stations</span> <span class="update-card__label">${m.label}</span></li>`));
    assert.doesNotMatch(html, /update-card__number">[-−]2</);
  });
});
