// The Dashboard (brief §2.2; admin-shell.md §7, §15.2): which cards each role sees and
// where each links, that each card counts what its badge counts, the cost card with no
// Cost Explorer figures ("Not connected yet") and with some, the visits card's chart
// and week-on-week change, the latest website changes (one item per publish, people
// only), and a card that fails on its own. Final polish (R34): the University board
// card is gone; Check-ins overdue is new (admins); archived messages and drafts or
// deleted projects are left out (D2, D8).

// How the Dashboard is built: src/services/dashboard.js has one loader per card
// (inquiries, key figures, entries, check-ins, cost, visits, help, website changes).
// loadDashboard() runs the loaders the person's role allows, each on its own, so one
// failing card is drawn in its error state while the rest still load.
//
// Set-up: one database with seed-demo.sql; admin, editor and viewer sessions from
// signedInCookie(). The tests compare each card's number with the sidebar badge or the
// screen it links to (badgeCounts, Data's replySpeed, Spending's costSummary), because
// the same figure must never read differently in two places. No AWS call is ever
// made: the cost card only reads what the Cost Explorer job copied into aws_cost_cache.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const dashboard = await import('../../src/services/dashboard.js');
const { badgeCounts } = await import('../../src/services/badges.js');
const { adminLinks } = await import('../../src/admin/nav.js');

const people = {};
const page = (who, url = '/admin') => request.get(url).set('Cookie', people[who].cookie);
// One card's HTML, found by its data-dashboard-card key.
const cardHtml = (html, key) => new RegExp(`<section class="card dash-card[^"]*" data-dashboard-card="${key}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
const decode = (s) => s.replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&#34;', '"');

before(async () => {
  for (const [who, roles] of [['admin', ['admin']], ['editor', ['editor']], ['viewer', ['viewer']]]) {
    const { id, cookie } = await signedInCookie(roles, { displayName: `Dash ${who[0].toUpperCase()}${who.slice(1)}` });
    people[who] = { id, cookie, user: { id, roles } };
  }
});

// Which cards each role sees, where they link, and the page structure (one h1, a
// labelled section and h2 per card, no inline style under the CSP).
describe('cards per role', () => {
  test('each role sees the cards for what it can open, in order', async () => {
    const keys = async (who) => [...(await page(who).expect(200)).text.matchAll(/data-dashboard-card="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(await keys('admin'), ['inquiries', 'metric', 'entries', 'checkins', 'cost', 'views', 'help', 'changes']);
    // R23: a Website editor has no Dashboard; /admin sends them to the Website.
    const ed = await page('editor').expect(303);
    assert.equal(ed.headers.location, '/admin/website');
    assert.deepEqual(await keys('viewer'), ['inquiries', 'metric', 'entries', 'cost', 'views', 'changes']);
  });

  test('every card links to its area, through the area’s link builders', async () => {
    const res = await page('admin').expect(200);
    const more = (key) => /<p class="card__more"><a href="([^"]+)">/.exec(cardHtml(res.text, key))?.[1];
    assert.equal(decode(more('inquiries')), adminLinks.inquiries.home());
    assert.equal(more('metric'), `${adminLinks.data.home()}?range=30d`, 'key figures open Data on the same 30 days');
    assert.equal(decode(more('entries')), adminLinks.projects.review());
    assert.equal(more('checkins'), adminLinks.projects.home());
    assert.doesNotMatch(res.text, /data-dashboard-card="applications"/, 'the University board card is gone (R28)');
    assert.equal(more('cost'), adminLinks.spending.home());
    assert.equal(more('views'), adminLinks.spending.home());
    assert.equal(more('help'), adminLinks.team.help());
    assert.equal(more('changes'), adminLinks.activity.websiteChanges());
    assert.match(cardHtml(res.text, 'entries'), />Review entries<\/a>/);
    const viewer = await page('viewer').expect(200);
    assert.match(cardHtml(viewer.text, 'entries'), />See the entries<\/a>/, 'viewers cannot review, so the link does not say so');
    for (const { more: m } of await dashboard.loadDashboard(people.admin.user)) if (m) assert.equal((await page('admin', m.href.split('#')[0])).status, 200, m.href);
  });

  test('one h1, cards are sections with an h2, no inline styles (CSP)', async () => {
    const res = await page('admin').expect(200);
    assert.equal((res.text.match(/<h1\b/g) ?? []).length, 1);
    const sections = res.text.match(/<section class="card dash-card[^>]*aria-labelledby="dash-[a-z]+-title">\s*<h2 class="card__title" id="dash-[a-z]+-title">/g) ?? [];
    assert.equal(sections.length, 8);
    assert.doesNotMatch(res.text, /\sstyle="/);
  });
});

// A card's count and the sidebar badge are two views of one query; if they ever
// differed, staff would not know which to trust.
describe('the list cards agree with the badges', () => {
  test('inquiries: newest first, at most four, an overdue one says so', async () => {
    const base = await db('inquiries').first('record_id', 'contact_id', 'inquiry_type_id', 'country_code');
    await db('inquiries').insert({ ...base, message: 'Old one', consent_to_contact: true, source_page: '/contact', submitted_at: db.raw("now() - interval '40 days'") });
    const data = await dashboard.dashboardInquiries();
    assert.equal(data.count, (await badgeCounts(people.admin.user)).inquiries);
    assert.ok(data.items.length <= 4);
    const times = data.items.map((i) => new Date(i.receivedAt).getTime());
    assert.deepEqual(times, [...times].sort((a, b) => b - a), 'newest first');
    assert.ok(data.overdue >= 1);
    const res = await page('admin').expect(200);
    const card = cardHtml(res.text, 'inquiries');
    assert.match(card, new RegExp(`<span class="badge badge--new">${data.count} new</span>`));
    if (data.items.some((i) => i.overdue)) assert.match(card, /<span class="badge badge--bad">Late<\/span>/);
  });

  test('entries and help count what their badges count', async () => {
    const c = await badgeCounts(people.admin.user);
    assert.equal((await dashboard.dashboardEntries()).count, c.entries);
    const id = randomUUID();
    const field = await signedInCookie(['field']);
    await db('field_help_messages').insert({ id, user_id: field.id, message: 'The app will not sync', device_created_at: db.fn.now(), client_app_version: 'test' });
    const help = await dashboard.dashboardHelp();
    assert.equal(help.count, (await badgeCounts(people.admin.user)).help);
    assert.equal(help.items[0].id, id);
    assert.equal(help.items[0].excerpt, 'The app will not sync');
    const res = await page('admin').expect(200);
    assert.match(cardHtml(res.text, 'help'), /“The app will not sync”/);
    for (const img of cardHtml(res.text, 'entries').match(/<img\b[^>]*>/g) ?? []) assert.match(img, /alt=""/);
  });
});

// The overdue card lists projects with the oldest missed check-in first, and leaves out
// drafts, Recently deleted projects and (when examples are hidden) example projects,
// exactly as the on-schedule key figure does.
describe('check-ins overdue (R34, LE C.1 #6)', () => {
  async function aProject(name, { deleted = false, example = false, status = 'active' } = {}) {
    const base = await db('projects').first('project_type_id', 'focus_area_id', 'province_id');
    const [p] = await db('projects')
      .insert({ ...base, slug: `dash-${randomUUID().slice(0, 8)}`, name, area_label: 'Honiara', status, start_date: '2026-01-01', is_published: false, is_example: example, deleted_at: deleted ? db.fn.now() : null })
      .returning('id');
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: p.id, name: 'Monthly visit', entry_type: 'visit', schedule: 'once', first_due_offset_days: 0, photos_required: 0, report_required: true, counts_toward_completion: false, weight: 1, sort_order: 0, start_date: '2026-01-01', due_window_days: 3 })
      .returning('id');
    return { id: p.id, rule: rule.id };
  }
  const overdueCheckin = (rule, daysAgo) => db('checkins').insert({ rule_id: rule, due_date: db.raw(`srca_today() - ${Number(daysAgo)}`) });

  test('the count and the projects with the oldest first; deleted projects left out; admins only', async () => {
    const before = await dashboard.dashboardCheckins();
    const old = await aProject('Aaa overdue oldest');
    await overdueCheckin(old.rule, 40);
    await overdueCheckin(old.rule, 20);
    const gone = await aProject('Deleted overdue', { deleted: true });
    await overdueCheckin(gone.rule, 60);
    const done = await aProject('Upcoming only');
    await db('checkins').insert({ rule_id: done.rule, due_date: db.raw('srca_today() + 5') });

    const data = await dashboard.dashboardCheckins({ limit: 50 });
    assert.equal(data.count - before.count, 2, 'two overdue check-ins on live projects');
    assert.ok(!data.items.some((i) => i.id === gone.id), 'a project in Recently deleted is left out');
    assert.ok(!data.items.some((i) => i.id === done.id), 'an upcoming check-in is not overdue');
    const mine = data.items.find((i) => i.id === old.id);
    assert.equal(mine.overdue, 2);
    assert.equal(mine.href, adminLinks.projects.project(old.id, 'checkins'));
    const dues = data.items.map((i) => i.oldestDue);
    assert.deepEqual(dues, [...dues].sort(), 'oldest first');

    const res = await page('admin').expect(200);
    const card = cardHtml(res.text, 'checkins');
    assert.match(card, /<h2 class="card__title" id="dash-checkins-title">[\s\S]*Check-ins overdue/);
    assert.match(card, new RegExp(`<span class="badge badge--new">${data.count} overdue</span>`));
    assert.doesNotMatch((await page('viewer').expect(200)).text, /data-dashboard-card="checkins"/, 'a viewer sees no check-ins card');
    await page('editor').expect(303); // a Website editor has no Dashboard (R23)
  });

  // D8: both check-in figures on the Dashboard leave out drafts and projects in Recently
  // deleted. The key figure's overallOnSchedule (src/services/progress.js) is not the
  // data lane's file: data-requests.md item 8 asks integration for its live rule, and
  // integration removes this `todo` when it applies it.
  test('deleting a project, or making it a draft, lowers both cards: Check-ins overdue and Check-ins on schedule', async () => {
    const { overallOnSchedule } = await import('../../src/services/progress.js');
    const gone = await aProject('Overdue then deleted');
    await overdueCheckin(gone.rule, 30);
    const draft = await aProject('Overdue then a draft');
    await overdueCheckin(draft.rule, 25);
    const before = { card: (await dashboard.dashboardCheckins()).count, key: (await overallOnSchedule()).overdue };
    await db('projects').where({ id: gone.id }).update({ deleted_at: db.fn.now(), is_published: false });
    await db('projects').where({ id: draft.id }).update({ is_draft: true, is_published: false });
    const after = { card: (await dashboard.dashboardCheckins()).count, key: (await overallOnSchedule()).overdue };
    assert.equal(after.card, before.card - 2, 'Check-ins overdue leaves them out');
    assert.equal(after.key, before.key - 2, 'Check-ins on schedule leaves them out too');
    assert.deepEqual((await dashboard.dashboardMetric()).onSchedule, await overallOnSchedule());
  });

  test('example projects count only while example data is shown', async () => {
    const ex = await aProject('Example overdue', { example: true });
    await overdueCheckin(ex.rule, 30);
    const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
    await setSetting('show_example_data', false, null);
    clearSettingsCache();
    try {
      assert.ok(!(await dashboard.dashboardCheckins({ limit: 50 })).items.some((i) => i.id === ex.id));
    } finally {
      await setSetting('show_example_data', true, null);
      clearSettingsCache();
    }
    assert.ok((await dashboard.dashboardCheckins({ limit: 50 })).items.some((i) => i.id === ex.id));
  });
});

describe('archived messages (D2)', () => {
  test('an archived message is not on the inquiries card or in its count', async () => {
    const base = await db('inquiries').first('record_id', 'contact_id', 'inquiry_type_id', 'country_code');
    const [row] = await db('inquiries').insert({ ...base, message: 'Archived one', consent_to_contact: true, source_page: '/contact' }).returning('id');
    const with1 = await dashboard.dashboardInquiries({ limit: 50 });
    assert.ok(with1.items.some((i) => i.id === row.id));
    await db('inquiries').where({ id: row.id }).update({ archived_at: db.fn.now() });
    const without = await dashboard.dashboardInquiries({ limit: 50 });
    assert.equal(without.count, with1.count - 1);
    assert.ok(!without.items.some((i) => i.id === row.id));
    assert.equal(without.count, (await badgeCounts(people.admin.user)).inquiries);
  });
});

describe('key figures (spec §9.2, IS 403)', () => {
  test('the median first reply over the last 30 days, the share within the limit, and check-ins on schedule', async () => {
    const { rangeWindow, replySpeed } = await import('../../src/services/insights.js');
    const { overallOnSchedule } = await import('../../src/services/progress.js');
    const data = await dashboard.dashboardMetric();
    const win = await rangeWindow('30d');
    assert.equal(data.from, win.from);
    assert.deepEqual(data.reply, await replySpeed(win), 'the same figures as Data on its last 30 days');
    assert.deepEqual(data.onSchedule, await overallOnSchedule());
    const card = cardHtml((await page('viewer').expect(200)).text, 'metric');
    if (data.reply.medianDays === null) assert.match(card, /No inquiry from the last 30 days has a reply yet/);
    else assert.match(card, new RegExp(`data-key-figure="reply">${data.reply.medianDays} working days?</p>\\s*<p class="stat__note">median first reply to inquiries, last 30 days`));
    if (data.onSchedule.pct === null) assert.match(card, /No check-ins due yet/);
    else assert.match(card, new RegExp(`data-key-figure="on-schedule">${data.onSchedule.pct}%</p>\\s*<p class="stat__note">check-ins on schedule across active projects`));
  });
});

// "Connected" means a copy from AWS has succeeded at least once; until then the card
// says so in words instead of showing $0.
describe('hosting cost', () => {
  test('no figures from AWS: "Not connected yet", and no AWS call', async () => {
    await db('aws_cost_cache').del();
    await db('aws_cost_fetches').del();
    const cost = await dashboard.dashboardCost();
    assert.equal(cost.connected, false);
    const res = await page('admin').expect(200);
    assert.match(cardHtml(res.text, 'cost'), /<p class="stat stat--words">Not connected yet<\/p>/);
  });

  test('this month’s figures: the total so far and Spending & traffic’s own month-end estimate', async () => {
    const { monthStart } = await dashboard.dashboardCost();
    // Connected means a copy from AWS succeeded (Spending & traffic's rule, services/costs.js).
    await db('aws_cost_fetches').insert({ kind: 'scheduled', outcome: 'ok' });
    await db('aws_cost_cache').insert([
      { month: monthStart, service: 'Amazon Elastic Compute Cloud - Compute', amount: '30.10', fetched_at: db.fn.now() },
      { month: monthStart, service: 'Amazon Relational Database Service', amount: '18.10', fetched_at: db.fn.now() },
    ]);
    const cost = await dashboard.dashboardCost();
    assert.equal(cost.connected, true);
    assert.equal(cost.monthToDate, 48.2);
    // Null on the first UTC day of a month, before AWS has reported a whole day.
    assert.ok(cost.estimate === null || cost.estimate >= 48.2);
    // The very figures Spending & traffic shows.
    const { costSummary } = await import('../../src/services/costs.js');
    const s = await costSummary();
    assert.equal(cost.monthToDate, s.monthToDate);
    assert.equal(cost.estimate, s.estimate);
    const res = await page('viewer').expect(200);
    const card = cardHtml(res.text, 'cost');
    assert.match(card, /<p class="stat">\$48\.20<\/p>/);
    if (cost.estimate === null) assert.match(card, /to today · budget alert at \$70\.00/);
    else assert.match(card, /on track for about \$[\d,.]+ · budget alert at \$70\.00/);
  });
});

// Seven daily bars from page_view_counts (counts only, no visitor data), the weekly
// total and the change on the week before. The chart's values are also in its
// aria-label, so a screen reader user gets the same information.
describe('website visits', () => {
  test('seven bars, the total and the change on the week before', async () => {
    const { days } = await dashboard.dashboardViews();
    assert.equal(days.length, 7);
    const day0 = Date.parse(`${days[0].day}T00:00:00Z`);
    const iso = (n) => new Date(day0 + n * 86400000).toISOString().slice(0, 10);
    const rows = [];
    for (let i = 0; i < 7; i += 1) rows.push({ path: '/about', day: days[i].day, views: 100 });
    for (let i = 1; i <= 7; i += 1) rows.push({ path: '/about', day: iso(-i), views: i === 7 ? 83 : 85 });
    await db('page_view_counts').insert(rows);
    const views = await dashboard.dashboardViews();
    assert.equal(views.total, 700);
    assert.equal(views.previous, 593);
    const res = await page('admin').expect(200);
    const card = cardHtml(res.text, 'views');
    assert.match(card, /<p class="stat">700<\/p>/);
    assert.match(card, /page views · up 18% on the week before/);
    assert.equal((card.match(/<rect\b/g) ?? []).length, 7);
    const label = /<svg class="sparkline"[^>]*role="img" aria-label="([^"]+)"/.exec(card)?.[1];
    assert.ok(label, 'the chart has its values in words');
    for (const d of days) assert.ok(label.includes(`${d.label} 100`), d.label);
  });
});

// Several rows written by one publish (same request id) read as one item; system
// changes are left out. Only admins get a link into Activity history (R23).
describe('latest website changes', () => {
  test('one item per publish, people only; linked to Activity history for admins', async () => {
    const req = `req-${randomUUID()}`;
    const [a] = await db('audit_log')
      .insert([
        { actor_user_id: people.editor.id, action: 'content.publish', entity_type: 'content_block', entity_id: '1', request_id: req },
        { actor_user_id: people.editor.id, action: 'content.publish', entity_type: 'content_block', entity_id: '2', request_id: req },
        { actor_label: 'system', action: 'content.publish', entity_type: 'content_block', entity_id: '3', request_id: null },
      ])
      .returning('id');
    const { items } = await dashboard.latestWebsiteChanges({ user: people.admin.user });
    const mine = items.filter((i) => i.actorName === 'Dash Editor');
    assert.equal(mine.length, 1, 'two rows of one publish are one item');
    assert.match(mine[0].sentence, /^Dash Editor published website text or an image \(2 changes\)$/);
    assert.equal(mine[0].href, adminLinks.activity.entry(mine[0].id));
    assert.ok(mine[0].id > a.id);
    assert.ok(!items.some((i) => /system/i.test(i.actorName ?? '')), 'the system is left out');
    const viewerView = await dashboard.latestWebsiteChanges({ user: people.viewer.user });
    // Activity history is admins' since R23 (the team lane closed activity.website), so
    // for anyone else the item has no link.
    const viewerItem = viewerView.items.find((i) => i.actorName === 'Dash Editor');
    assert.equal(viewerItem.href, null, 'no link into Activity history for a viewer');
    const res = await page('admin').expect(200);
    assert.match(cardHtml(res.text, 'changes'), /Dash Editor published website text or an image \(2 changes\)/);
  });
});

describe('a card that fails', () => {
  test('is drawn in its error state; the others still load', async () => {
    const cards = await dashboard.loadDashboard(people.admin.user, { loaders: { cost: () => Promise.reject(new Error('boom')) } });
    assert.equal(cards.find((c) => c.key === 'cost').state, 'error');
    assert.ok(cards.filter((c) => c.key !== 'cost').every((c) => c.state === 'ok'));
  });
});

// FA-9: one 12-hour clock in the admin (DESIGN_SPEC 4.18), from src/admin/format.js.
test('dates and times use one 12-hour clock', async () => {
  const { adminFormat, dateTimeFormat, clockFormat } = await import('../../src/admin/format.js');
  const { lastActiveText } = await import('../../src/services/team.js');
  const now = new Date('2026-12-02T20:07:00Z');
  assert.equal(adminFormat({ tz: 'UTC', now }).when(new Date('2026-12-02T08:05:00Z')), 'Today, 8:05 AM');
  assert.equal(dateTimeFormat('UTC').format(now), 'Dec 2, 2026, 8:07 PM');
  assert.equal(clockFormat('UTC').format(now), '8:07 PM');
  assert.equal(lastActiveText(new Date('2026-12-02T19:59:00Z'), 'admin', { timeZone: 'UTC', now, withApp: true }), 'Today, 7:59 PM (admin)');
});
