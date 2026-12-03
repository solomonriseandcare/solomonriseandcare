// Data insights (brief 2.9): who may open the page, the period chips, each figure's
// rule (spam, examples and the loader's baseline entries left out; "sent back" at least
// once; "on time" against the check-in's last day; reply speed in working days), and
// that every chart can be read without seeing it (summary, table, legend) under a CSP
// with no inline style or script.

//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). One account per role is signed in with signedInCookie() at load time. The
// clock is the CRM's own (crmClock(): the staff time zone and today), so day maths
// agree with the page. before() switches example data off (the launch state) and
// builds a known small world: seven inquiries (one spam, one example), one project
// with a check-in plan, a goal indicator, a field worker with entries that are on time,
// late and sent back once, waiting, and the data loader's baseline entry, plus an idle
// worker and page views. Each figure on the page is then checked against those rows.
// Why it matters: Data is what SRCA reports to its board and funders. A spam message,
// an example row or the loader's baseline entry counted as real work would overstate
// what SRCA did.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const insights = await import('../../src/services/insights.js');
const crm = await import('../../src/services/crm.js');
const { startOfDayIn, makeCalendar } = await import('../../src/services/holidays.js');

// One signed-in cookie per role, and a shortcut to open a Data page as one of them.
const who = {};
for (const role of ['admin', 'editor', 'viewer', 'field']) who[role] = await signedInCookie([role]);
const page = (role, url = '/admin/data') => request.get(url).set('Cookie', who[role].cookie);

const clock = await crm.crmClock();
const tz = clock.calendar.tz;
const today = clock.today;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Noon on a staff day, as an instant. */
const noon = (iso) => new Date(startOfDayIn(tz, iso).getTime() + 12 * 3600_000);
/** The Monday on or before a day. */
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));

let seq = 0;
// An inquiry through the real intake service, received daysAgo days ago, optionally
// spam or an example, so the figures can be checked for what they leave out.
async function inquiry(type, { daysAgo = 3, sourcePage = '/contact', spam = false, example = false } = {}) {
  seq += 1;
  const out = await crm.receiveInquiry(
    {
      type,
      name: `Person ${seq}`,
      email: `ins-${process.pid}-${seq}@example.org`,
      countryCode: 'US',
      pillarKeys: ['education'],
      supportKeys: ['funding'],
      message: `Message ${seq}`,
      consent: true,
      sourcePage,
      ...(type === 'business' ? { organization: 'Shop' } : {}),
    },
    spam ? { spamReason: 'honeypot' } : {},
  );
  await db('inquiries').where({ id: out.inquiryId }).update({ submitted_at: noon(addDays(today, -daysAgo)), is_example: example });
  return out.inquiryId;
}

// ---------------------------------------------------------------------------------
// Fixtures: inquiries, a project with a check-in plan, entries, page views

const fx = {};
before(async () => {
  // Launch state: example data hidden (brief 2.11), so the example rows below are left out.
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
  await inquiry('donor', { sourcePage: '/get-involved/donate' });
  await inquiry('donor', { sourcePage: '/get-involved/donate' });
  await inquiry('funder', { sourcePage: '/contact' });
  await inquiry('volunteer_mentor', { sourcePage: '/get-involved' });
  await inquiry('business', { sourcePage: '/projects/csv-water' });
  await inquiry('donor', { spam: true });
  await inquiry('donor', { example: true });

  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').orderBy('id').first('id');
  const province = await db('provinces').orderBy('id').first('id');
  const [project] = await db('projects')
    .insert({ slug: 'ins-wash', name: 'Ins Wash Stations', project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Auki', status: 'active', start_date: '2025-03-01', is_published: true })
    .returning('id');
  fx.projectId = project.id;
  const [rule] = await db('project_checkin_rules')
    .insert({ project_id: project.id, name: 'Monthly visit', entry_type: 'visit', schedule: 'once', first_due_offset_days: 0, photos_required: 0, report_required: true, counts_toward_completion: false, weight: 1, sort_order: 0, start_date: '2025-03-01', due_window_days: 3 })
    .returning('id');
  const due = addDays(today, -10);
  const [checkin] = await db('checkins').insert({ rule_id: rule.id, due_date: due }).returning('id');
  const [checkin2] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, -20) }).returning('id');

  const [metric] = await db('metric_definitions').insert({ key: 'ins_wash_stations', unit: 'stations', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: false }).returning('id');
  const [mv] = await db('metric_definition_versions').insert({ metric_definition_id: metric.id, version_no: 1, label: 'Wash stations', definition_text: 'Built.', dedupe_rule_text: 'Once.' }).returning('id');
  await db('metric_definitions').where({ id: metric.id }).update({ published_version_id: mv.id, draft_version_id: mv.id });

  fx.worker = await signedInCookie(['field'], { displayName: 'Aaron Kiko' });
  fx.idle = await signedInCookie(['field'], { displayName: 'Zed Idle' });
  const entry = (status, extra = {}) => ({
    project_id: project.id,
    entry_type: 'visit',
    submitted_by: fx.worker.id,
    device_created_at: noon(addDays(today, -2)),
    received_at: noon(addDays(today, -2)),
    visit_date: addDays(today, -2),
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'pending_review' ? null : who.admin.id,
    reviewed_at: status === 'pending_review' ? null : new Date(),
    review_comment: status === 'needs_changes' ? 'Add the count, please.' : null,
    client_app_version: 'test',
    ...extra,
  });
  // On time: made on the phone within the check-in's window (due + 3 days).
  const [onTime] = await db('field_reports').insert(entry('approved', { device_created_at: noon(addDays(due, 2)) })).returning('id');
  // Late, and sent back once (then approved): counts as sent back.
  const [late] = await db('field_reports').insert(entry('approved', { device_created_at: noon(addDays(today, -2)) })).returning('id');
  const [waiting] = await db('field_reports').insert(entry('pending_review')).returning('id');
  await db('field_reports').insert(entry('approved', { client_app_version: 'srca-program-data' })); // the loader's baseline
  await db('field_report_checkins').insert([
    { report_id: onTime.id, checkin_id: checkin.id },
    { report_id: late.id, checkin_id: checkin2.id },
  ]);
  await db('audit_log').insert({ action: 'report.needs_changes', entity_type: 'field_report', entity_id: late.id, actor_user_id: who.admin.id });
  await db('field_metric_values').insert([
    { report_id: onTime.id, metric_definition_id: metric.id, value: 60 },
    { report_id: late.id, metric_definition_id: metric.id, value: 45 },
    { report_id: waiting.id, metric_definition_id: metric.id, value: 99 },
  ]);
  await db('projects').where({ id: project.id }).update({ progress_mode: 'goal', goal_metric_id: metric.id, goal_target: 150 });

  await db('page_view_counts').insert([
    { path: '/', day: addDays(today, -1), views: 40 },
    { path: '/projects/ins-wash', day: addDays(today, -1), views: 12 },
    { path: '/about', day: addDays(today, -40), views: 5 },
  ]);
});

// ---------------------------------------------------------------------------------

// Data is for admins and view-only staff; downloads and Tables are admin-only.
describe('who may open it', () => {
  test('admin and view-only: 200; a Website editor (R23) and field staff 403; visitors sign in', async () => {
    for (const role of ['admin', 'viewer']) await page(role).expect(200);
    for (const role of ['editor', 'field']) await page(role).expect(403);
    const res = await request.get('/admin/data').expect(303);
    assert.match(res.headers.location, /^\/login\?next=/);
  });

  test('downloads and Tables are for admins', async () => {
    const admin = await page('admin').expect(200);
    // Inquiries, contacts, entries, projects and (final polish R33) hosting costs.
    assert.equal((admin.text.match(/Download CSV/g) ?? []).length, 5);
    assert.match(admin.text, /href="\/admin\/data\/tables"/);
    for (const role of ['viewer']) {
      const res = await page(role).expect(200);
      assert.doesNotMatch(res.text, /Download CSV/);
      assert.match(res.text, /Spreadsheet downloads are for admins\./);
      assert.doesNotMatch(res.text, /href="\/admin\/data\/tables"/);
    }
  });
});

// The period chips (30 days, 3 months, this year) and how each buckets its chart.
describe('the period', () => {
  test('a bad period shows the last 3 months; every chip works', async () => {
    const res = await page('admin', '/admin/data?range=bogus').expect(200);
    assert.match(res.text, /<a class="range-chip" href="\/admin\/data\?range=3m" aria-current="true">Last 3 months<\/a>/);
    for (const key of ['30d', '3m', 'year', 'all']) {
      const r = await page('viewer', `/admin/data?range=${key}`).expect(200);
      assert.match(r.text, new RegExp(`href="/admin/data\\?range=${key}" aria-current="true"`));
    }
  });

  test('windows: 30 days, 3 months, this year; buckets by week then month', async () => {
    const w30 = await insights.rangeWindow('30d');
    assert.equal(w30.from, addDays(today, -29));
    assert.equal(w30.inquiryBucket, 'week');
    assert.equal(w30.monthlyBucket, 'week');
    const w3 = await insights.rangeWindow('3m');
    assert.equal(w3.inquiryBucket, 'week');
    assert.equal(w3.monthlyBucket, 'month');
    const wy = await insights.rangeWindow('year');
    assert.equal(wy.from, `${today.slice(0, 4)}-01-01`);
    assert.equal(wy.inquiryBucket, 'month');
    assert.equal(insights.addMonths('2026-03-31', -1), '2026-02-28');
  });
});

// Each figure's rule, checked against the rows made in before().
describe('the figures', () => {
  test('inquiries by kind leave out spam and examples', async () => {
    const win = await insights.rangeWindow('30d');
    const out = await insights.inquiriesOverTime(win);
    assert.equal(out.total, 5);
    const sums = Object.fromEntries(out.series.map((s) => [s.key, s.values.reduce((a, b) => a + b, 0)]));
    assert.deepEqual(sums, { donors: 2, funders: 1, volunteers: 1, other: 1 });
    assert.deepEqual(out.series.map((s) => s.className), ['chart__s1', 'chart__s2', 'chart__s3', 'chart__s4']);
    const week = mondayOf(addDays(today, -3));
    const i = out.starts.indexOf(week);
    assert.ok(i >= 0, 'the week of the messages is a bucket');
    assert.equal(out.series[0].values[i], 2);
  });

  test('where inquiries come from, grouped by page', async () => {
    const win = await insights.rangeWindow('30d');
    const rows = await insights.inquirySources(win);
    const by = Object.fromEntries(rows.map((r) => [r.group, r.count]));
    assert.deepEqual(by, { Donate: 2, Contact: 1, 'Get involved': 1, "A project's page": 1 });
    const total = rows.reduce((a, r) => a + r.pct, 0);
    assert.ok(total >= 98 && total <= 102, `percentages add up to about 100 (${total})`);
  });

  test('reply speed: mean working days and the share within the limit', async () => {
    const monday = mondayOf(addDays(today, -35));
    const ids = [];
    for (let k = 0; k < 3; k += 1) ids.push(await inquiry('funder', { daysAgo: 0 }));
    await db('inquiries').whereIn('id', ids).update({ submitted_at: noon(monday) });
    await db('inquiries').where({ id: ids[0] }).update({ first_staff_response_at: noon(addDays(monday, 1)) }); // 1 working day
    await db('inquiries').where({ id: ids[1] }).update({ first_staff_response_at: noon(addDays(monday, 3)) }); // 3 working days
    const win = await insights.rangeWindow('3m');
    const out = await insights.replySpeed(win, { since: startOfDayIn(tz, monday), until: startOfDayIn(tz, addDays(monday, 1)) });
    assert.equal(out.received, 3);
    assert.equal(out.answered, 2);
    assert.equal(out.averageDays, 2);
    assert.equal(out.withinPct, 67, 'two on time, one never answered and long overdue');
  });

  test('median: the middle value, or the mean of the two middle ones', () => {
    assert.equal(insights.median([]), null);
    assert.equal(insights.median([3, 1, 2]), 2);
    assert.equal(insights.median([4, 1, 3, 2]), 2.5);
  });

  // Spec §9.2: the median first staff response in business days (Monday to Friday, less
  // public holidays: the holidays service's calendar) and "% answered within 5 business days".
  test('reply speed: the median in working days, weekends and holidays left out, and the share within 5 working days', async () => {
    const monday = mondayOf(addDays(today, -63));
    const ids = [];
    for (let k = 0; k < 6; k += 1) ids.push(await inquiry('donor', { daysAgo: 0 }));
    await db('inquiries').whereIn('id', ids).update({ submitted_at: noon(monday) });
    // Days after Monday's message: same day, Tuesday, Friday, next Monday, next Wednesday; one never answered.
    for (const [i, after] of [[0, 0], [1, 1], [2, 4], [3, 7], [4, 9]]) {
      await db('inquiries').where({ id: ids[i] }).update({ first_staff_response_at: noon(addDays(monday, after)) });
    }
    const day = { since: startOfDayIn(tz, monday), until: startOfDayIn(tz, addDays(monday, 1)) };
    // Weekends only: 0, 1, 4, 5 and 7 working days; the reply on day 5 is the last on time.
    const plain = { ...clock, calendar: makeCalendar({ tz }), days: 5 };
    const a = await insights.replySpeed(await insights.rangeWindow('3m', { clock: plain }), day);
    assert.equal(a.received, 6);
    assert.equal(a.answered, 5);
    assert.equal(a.medianDays, 4);
    assert.equal(a.averageDays, 3.4);
    assert.equal(a.withinPct, 67, '4 within 5 working days, 1 answered late, 1 never answered');
    assert.equal(a.limitDays, 5);
    // A public holiday on the Wednesday: 0, 1, 3, 4 and 6 working days.
    const holiday = { ...clock, calendar: makeCalendar({ tz, holidays: [addDays(monday, 2)] }), days: 5 };
    const b = await insights.replySpeed(await insights.rangeWindow('3m', { clock: holiday }), day);
    assert.equal(b.medianDays, 3);
    assert.equal(b.averageDays, 2.8);
    assert.equal(b.withinPct, 67);
  });

  test('the Dashboard\'s key figure counts only the last 30 days', async () => {
    const dashboard = await import('../../src/services/dashboard.js');
    const before = await dashboard.dashboardMetric();
    const inside = await inquiry('funder', { daysAgo: 12 });
    const outside = await inquiry('funder', { daysAgo: 31 });
    const submitted = await db('inquiries').whereIn('id', [inside, outside]).select('id', 'submitted_at');
    for (const r of submitted) await db('inquiries').where({ id: r.id }).update({ first_staff_response_at: new Date(r.submitted_at.getTime() + 26 * 3600_000) });
    const out = await dashboard.dashboardMetric();
    assert.equal(out.from, addDays(today, -29));
    assert.equal(out.reply.received, before.reply.received + 1, 'the 31-day-old message is left out');
    assert.equal(out.reply.answered, before.reply.answered + 1);
    const res = await page('admin', '/admin').expect(200);
    const card = /<section class="card dash-card" data-dashboard-card="metric"[\s\S]*?<\/section>/.exec(res.text)?.[0] ?? '';
    assert.match(card, new RegExp(`data-key-figure="reply">${out.reply.medianDays} working days?</p>`));
    assert.match(card, /median first reply to inquiries, last 30 days/);
    if (out.reply.withinPct !== null) assert.match(card, new RegExp(`${out.reply.withinPct}% answered within 5 working days`));
    assert.match(card, /check-ins on schedule across active projects/);
  });

  test('field entries: approved, sent back at least once, waiting; the baseline left out', async () => {
    const win = await insights.rangeWindow('30d');
    const out = await insights.entriesOverTime(win);
    const sum = (k) => out.buckets.reduce((a, b) => a + b[k], 0);
    assert.equal(sum('received'), 3);
    assert.equal(sum('approved'), 2);
    assert.equal(sum('sentBack'), 1);
    assert.equal(sum('waiting'), 1);
  });

  test('field workers: entries, on time against the check-in, sent back; idle staff listed with 0', async () => {
    const win = await insights.rangeWindow('30d');
    const rows = await insights.fieldWorkers(win);
    const aaron = rows.find((r) => r.userId === fx.worker.id);
    assert.deepEqual({ entries: aaron.entries, timed: aaron.timed, onTime: aaron.onTime, onTimePct: aaron.onTimePct, sentBack: aaron.sentBack }, { entries: 3, timed: 2, onTime: 1, onTimePct: 50, sentBack: 1 });
    const idle = rows.find((r) => r.userId === fx.idle.id);
    assert.equal(idle.entries, 0);
    assert.equal(idle.onTimePct, null);
  });

  test('project progress: a goal reads "105 of 150 wash stations"', async () => {
    const list = await insights.projectProgressList();
    const p = list.find((x) => x.id === fx.projectId);
    assert.equal(p.progress.kind, 'goal');
    assert.equal(p.progress.label, '105 of 150 wash stations');
    assert.equal(p.progress.pct, 70);
    const res = await page('viewer', '/admin/data?range=30d').expect(200);
    assert.match(res.text, /105 of 150 wash stations/);
  });

  test('page views by period and the most-viewed projects', async () => {
    const res = await page('admin', '/admin/data?range=30d').expect(200);
    assert.match(res.text, /Ins Wash Stations/);
    const data = await insights.insightsData('30d');
    assert.equal(data.views.total, 52, 'the 40-day-old views are outside the last 30 days');
    assert.deepEqual(data.views.topProjects.map((p) => [p.slug, p.views]), [['ins-wash', 12]]);
    const all = await insights.insightsData('all');
    assert.equal(all.views.total, 57);
  });
});

// WCAG and the CSP: every chart has a name, a text summary and a data table (a reader
// who can't see the picture gets the same facts), and is drawn without inline style or
// script.
describe('readable without the picture, and the CSP', () => {
  test('every chart names itself, has a summary and a table; legends for two or more series', async () => {
    const res = await page('admin', '/admin/data?range=30d').expect(200);
    const html = res.text;
    const figures = html.match(/<figure class="chart"[\s\S]*?<\/figure>/g) ?? [];
    assert.ok(figures.length >= 3, `charts drawn: ${figures.length}`);
    for (const f of figures) {
      const ids = /<svg class="chart__svg"[^>]*role="img"[^>]*aria-labelledby="([^"]+)"/.exec(f)?.[1];
      assert.ok(ids, 'svg role=img with aria-labelledby');
      for (const id of ids.split(' ')) assert.match(html, new RegExp(`id="${id}"`), `#${id} exists`);
      assert.match(f, /<details class="chart__table">\s*<summary>Show the numbers<\/summary>/);
    }
    const inq = figures.find((f) => f.includes('ins-inquiries'));
    assert.match(inq, /chart__legend[\s\S]*Donors[\s\S]*Funders[\s\S]*Volunteers &amp; mentors[\s\S]*Other/);
    const views = figures.find((f) => f.includes('ins-views'));
    assert.doesNotMatch(views, /chart__legend/, 'one series: no legend');
  });

  test('the numbers table holds the counts', async () => {
    const res = await page('admin', '/admin/data?range=30d').expect(200);
    const inq = (res.text.match(/<figure class="chart" aria-labelledby="ins-inquiries-title">[\s\S]*?<\/figure>/) ?? [''])[0];
    const week = mondayOf(addDays(today, -3));
    const label = `Week of ${new Date(`${week}T00:00:00Z`).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
    const row = new RegExp(`<th scope="row">${label}</th><td class="num">2</td><td class="num">1</td><td class="num">1</td><td class="num">1</td><td class="num">5</td>`);
    assert.match(inq, row);
  });

  test('no style attributes and no inline scripts', async () => {
    for (const key of ['30d', '3m', 'year', 'all']) {
      const res = await page('admin', `/admin/data?range=${key}`).expect(200);
      assert.doesNotMatch(res.text, /\sstyle=/, key);
      assert.doesNotMatch(res.text, /<script(?![^>]*\bsrc=)[^>]*>/, key);
      assert.doesNotMatch(res.text, /\son[a-z]+=/i, key);
    }
  });
});
