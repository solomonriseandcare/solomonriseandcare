// Regression tests for the "numbers" sweep (2026-12-02): the bugs found in how SRCA's
// figures are counted and shown, each pinned here so it cannot come back.
//   1. A rejected or withdrawn entry stays closed: a phone's Fix that arrives after the
//      decision is kept in the history as not used, and keeping a phone version left
//      open on a closed entry is refused (services/sync.js createRevision,
//      services/reports.js resolveConflict).
//   2. The Dashboard's cost card has no "on track for" figure before AWS has reported a
//      whole day of the month, as Spending & traffic (services/costs.js dashboardCost,
//      views/admin/dashboard/_cost-card.ejs).
//   3. An impact figure whose indicator was retired still shows that indicator as its
//      choice on the Website page (views/admin/website/_key-figures.ejs).
//   4. The quarterly report's stories are counted by staff calendar days, like its
//      updates (services/public-safe.js collectFacts and forAi).
//   5. Every fixed public page has a name in Spending & traffic (services/pageViews.js).
//
// STAFF_TZ is SRCA's own (Honiara), as on production, whatever this machine's .env says.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import ejs from 'ejs';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ env: { STAFF_TZ: 'Pacific/Guadalcanal' } });
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { default: config, ROOT_DIR } = await import('../../src/config.js');
const { clearSettingsCache, SETTING_DEFAULTS } = await import('../../src/services/settings.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;

/** A staff session with its CSRF token, as a browser would hold it. */
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const flashOf = async (who) => {
  // The flash is shown once, on the next page; To review's Approved filter is a cheap one.
  const res = await page(who, '/admin/projects/review?status=approved').expect(200);
  return /class="toast__text">([^<]*)</.exec(res.text)?.[1] ?? '';
};
const field = (who) => ({
  post: (url, body) => request.post(url).set('Cookie', who.cookie).set('X-SRCA-Client', 'field').send(body),
});

async function makeProject({ members = [], real = false } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `sweep-numbers-${seq}`,
      name: `Sweep numbers school ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      start_date: addDays(today, -400),
      status: 'active',
      is_example: !real,
      is_published: real,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: project.id, user_id: m.id })));
  return project.id;
}

async function postEntry(who, projectId, overrides = {}) {
  const body = {
    id: randomUUID(),
    projectId,
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: 'Visited the classroom.',
    checkinIds: [],
    metrics: {},
    gps: { lat: -9.4312345, lon: 159.9512345, accuracy: 12, status: 'captured' },
    consentIds: [],
    photoIds: [],
    appVersion: 'test-1',
    ...overrides,
  };
  await field(who).post('/api/field/reports', body).expect(201);
  return body;
}
const reportRow = (id) => db('field_reports').where({ id }).first();

let worker;
let reviewer;
let admin;
let projectId;

before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  // The Website editor opens only the Website now (final polish R23): reviewers are admins.
  reviewer = await session(['admin']);
  admin = await session(['admin']);
  projectId = await makeProject({ members: [worker] });
});

// ---------------------------------------------------------------------------------
// 1. Closed entries stay closed

describe('a rejected or withdrawn entry is not reopened by a late phone version', () => {
  test('a Fix made offline before the rejection is kept as not used; the entry stays rejected', async () => {
    const entry = await postEntry(worker, projectId);
    await form(reviewer, `/admin/projects/review/${entry.id}/send-back`, { comment: 'Check the date', expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'needs_changes');
    // Reject leaves the version at 1, so the phone's Fix (made from version 1) still matches it.
    await form(reviewer, `/admin/entries/${entry.id}/reject`, { reason: 'Duplicate', expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'rejected');

    const revisionId = randomUUID();
    const res = await field(worker)
      .post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId, baseVersion: 1, note: 'Fixed offline' })
      .expect(201);
    assert.equal(res.body.applied, false);
    assert.equal(res.body.status, 'rejected', 'the phone hears the entry is closed');
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'rejected', 'still rejected, not back in To review');
    assert.equal(row.version, 1);
    assert.equal(row.note, 'Visited the classroom.', 'the live content is untouched');

    const rev = await db('field_report_revisions').where({ revision_client_id: revisionId }).first();
    assert.equal(rev.is_conflict, true);
    assert.equal(rev.resolution, 'discarded', 'kept in the history, marked not used');
    assert.equal(rev.resolved_by, null, 'nobody chose it');
    assert.equal(rev.snapshot.note, 'Fixed offline', 'nothing is lost');

    // Sending it again is a repeat with the same answer.
    const again = await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId, baseVersion: 1, note: 'Fixed offline' }).expect(200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.applied, false);
    assert.equal(again.body.status, 'rejected');

    const show = await page(reviewer, `/admin/entries/${entry.id}`).expect(200);
    assert.doesNotMatch(show.text, /Two versions to choose from/, 'no choice waits on a closed entry');
    assert.match(show.text, /Not used/);
  });

  test('a withdrawn entry keeps its numbers off the website when a late Fix arrives', async () => {
    const entry = await postEntry(worker, projectId);
    await form(reviewer, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'approved');
    await form(reviewer, `/admin/entries/${entry.id}/withdraw`, { reason: 'Wrong month', expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'withdrawn');

    const res = await field(worker)
      .post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Fixed offline' })
      .expect(201);
    assert.equal(res.body.applied, false);
    assert.equal(res.body.status, 'withdrawn');
    assert.equal((await reportRow(entry.id)).status, 'withdrawn');
  });

  test('a phone version left open on a rejected entry cannot be kept; keeping the current one clears it', async () => {
    const entry = await postEntry(worker, projectId);
    await form(reviewer, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Staff version' }).expect(303);
    await form(reviewer, `/admin/entries/${entry.id}/reject`, { reason: 'Duplicate', expectedVersion: 2 }).expect(303);
    await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version' }).expect(201);
    const late = await db('field_report_revisions').where({ report_id: entry.id, is_conflict: true }).first();
    assert.equal(late.resolution, 'discarded', 'a version arriving after the rejection is not left waiting');

    // A version still open from before this rule (production data): as if it were waiting.
    await db('field_report_revisions').where({ id: late.id }).update({ resolution: null, resolved_at: null, resolved_by: null });
    await form(reviewer, `/admin/entries/${entry.id}/conflicts/${late.id}`, { keep: 'phone' }).expect(303);
    assert.match(await flashOf(reviewer), /This entry was rejected, so it can no longer be changed/);
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'rejected', 'keeping the phone version does not reopen it');
    assert.equal(row.note, 'Staff version');
    assert.equal((await db('field_report_revisions').where({ id: late.id }).first()).resolution, null, 'nothing changed');

    await form(reviewer, `/admin/entries/${entry.id}/conflicts/${late.id}`, { keep: 'current' }).expect(303);
    assert.equal((await db('field_report_revisions').where({ id: late.id }).first()).resolution, 'discarded');
    assert.equal((await reportRow(entry.id)).status, 'rejected');
  });
});

// ---------------------------------------------------------------------------------
// 2. The Dashboard's cost card on the first day of a UTC month

describe('the Dashboard cost card before AWS has reported a whole day of the month', () => {
  test('has no estimate, as Spending & traffic, and does not say "on track for about $0.00"', async () => {
    const costs = await import('../../src/services/costs.js');
    const { adminFormat } = await import('../../src/admin/format.js');
    // A good copy made at 06:00 UTC on 1 December: AWS has nothing for December yet.
    await db('aws_cost_fetches').insert({ kind: 'scheduled', outcome: 'ok', detail: null, attempted_at: new Date('2026-12-01T06:00:00Z') });
    await db('aws_cost_cache').insert({ month: '2026-11-01', service: 'Amazon Relational Database Service', amount: 30, currency: 'USD', is_estimated: false, fetched_at: new Date('2026-12-01T06:00:00Z') });
    const now = new Date('2026-12-01T12:00:00Z');
    const pageFigures = await costs.costPage({ now });
    assert.equal(pageFigures.current.estimate, null, 'Spending & traffic shows no estimate yet');
    const card = await costs.dashboardCost({ now });
    assert.equal(card.connected, true);
    assert.equal(card.estimate, null, 'the Dashboard shows the same: none');

    const html = await ejs.renderFile(path.join(ROOT_DIR, 'src/views/admin/dashboard/_cost-card.ejs'), {
      c: { key: 'cost', icon: 'icon-cost', title: 'Hosting cost', state: 'ok', data: card, more: null },
      fmt: adminFormat({ now }),
    });
    assert.doesNotMatch(html, /on track for/);
    assert.match(html, /to today · budget alert at \$70\.00/);
    // With an estimate the words are there.
    const withEstimate = await ejs.renderFile(path.join(ROOT_DIR, 'src/views/admin/dashboard/_cost-card.ejs'), {
      c: { key: 'cost', icon: 'icon-cost', title: 'Hosting cost', state: 'ok', data: { ...card, estimate: 61.5 }, more: null },
      fmt: adminFormat({ now }),
    });
    assert.match(withEstimate, /on track for about \$61\.50 · budget alert/);
  });
});

// ---------------------------------------------------------------------------------
// 3. An impact figure whose indicator was retired

describe('an impact figure whose indicator has been retired', () => {
  test('the Website page still shows that indicator as the figure’s choice, not the first one', async () => {
    const [m] = await db('metric_definitions')
      .insert({ key: 'sweep_wash_stations', unit: 'stations', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, approved_at: db.fn.now() })
      .returning('id');
    const [v] = await db('metric_definition_versions')
      .insert({ metric_definition_id: m.id, version_no: 1, label: 'Sweep wash stations', definition_text: 'Wash stations built.', dedupe_rule_text: 'Each station once.' })
      .returning('id');
    await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
    const slots = SETTING_DEFAULTS.key_figures.map((f) => (f.id === 'water' ? { ...f, metric: 'sweep_wash_stations', pillar: null } : { ...f }));
    await db('settings').insert({ key: 'key_figures', value: JSON.stringify(slots) }).onConflict('key').merge();
    clearSettingsCache();
    try {
      const selectedOf = async () => {
        const doc = parse((await page(admin, '/admin/website?page=projects').expect(200)).text);
        const select = doc.querySelector('#figure-water-metric');
        assert.ok(select, 'the figure’s form');
        return select.querySelectorAll('option').filter((o) => o.hasAttribute('selected'));
      };
      const live = await selectedOf();
      assert.deepEqual(live.map((o) => o.getAttribute('value')), ['sweep_wash_stations']);

      // Tags & indicators → Remove on an indicator in use retires it (metrics.js removeIndicator).
      await db('metric_definitions').where({ id: m.id }).update({ retired_at: db.fn.now() });
      clearSettingsCache();
      const retired = await selectedOf();
      assert.equal(retired.length, 1, 'the figure still has its own choice selected');
      assert.equal(retired[0].getAttribute('value'), 'sweep_wash_stations');
      assert.ok(retired[0].hasAttribute('disabled'), 'it cannot be saved again');
      assert.match(retired[0].text, /No longer on the website/);
    } finally {
      await db('settings').where({ key: 'key_figures' }).del();
      clearSettingsCache();
    }
  });
});

// ---------------------------------------------------------------------------------
// 4. The quarterly report's stories, by staff calendar day

describe('the quarterly report counts stories by staff calendar days', () => {
  test('a story published early on the first day of the quarter (Honiara) is in that quarter, not the one before', async () => {
    assert.equal(config.staffTz, 'Pacific/Guadalcanal');
    const ps = await import('../../src/services/public-safe.js');
    const pid = await makeProject({ real: true });
    const staff = await signedInCookie(['editor']);
    const story = async (title, publishedAt) => {
      const [consent] = await db('consent_records')
        .insert({ consenter_name: 'Example person', relationship: 'self', subject_kind: 'adult', allows_story: true, method: 'signed_paper', obtained_by: staff.id, obtained_at: new Date('2026-09-01T00:00:00Z') })
        .returning('id');
      const [s] = await db('stories').insert({ project_id: pid, consent_record_id: consent.id, status: 'published', published_by: staff.id, published_at: new Date(publishedAt) }).returning('id');
      const [ver] = await db('story_versions').insert({ story_id: s.id, version_no: 1, title, body: `${title}.` }).returning('id');
      await db('stories').where({ id: s.id }).update({ published_version_id: ver.id });
    };
    await story('First of October, 09:00 in Honiara', '2026-09-30T22:00:00Z');
    await story('First of January, 07:00 in Honiara', '2026-12-31T20:00:00Z');
    await story('Last of December, 22:00 in Honiara', '2026-12-31T11:00:00Z');

    const titles = async (periodStart, periodEnd) => {
      const facts = await ps.collectFacts({ periodStart, periodEnd });
      return facts.projects.find((p) => p.id === pid).stories.map((s) => s.title).sort();
    };
    assert.deepEqual(await titles('2026-10-01', '2026-12-31'), ['First of October, 09:00 in Honiara', 'Last of December, 22:00 in Honiara']);
    assert.deepEqual(await titles('2026-07-01', '2026-09-30'), []);
    assert.deepEqual(await titles('2027-01-01', '2027-03-31'), ['First of January, 07:00 in Honiara']);
    // The AI's facts use the same window.
    const { name } = await db('projects').where({ id: pid }).first('name');
    const ai = await ps.forAi({ periodStart: '2026-10-01', periodEnd: '2026-12-31' });
    const mine = ai.projects.find((p) => p.name === name);
    assert.deepEqual(mine.stories.map((s) => s.title).sort(), ['First of October, 09:00 in Honiara', 'Last of December, 22:00 in Honiara']);
  });
});

// ---------------------------------------------------------------------------------
// 5. Page names in Spending & traffic

describe('Most-viewed pages names every fixed public page', () => {
  test('the Share page has a name, as every other fixed page; the old Reports address keeps one for its past views', async () => {
    const { pageLabels, countablePath } = await import('../../src/services/pageViews.js');
    const { FIXED_PUBLIC_PATHS } = await import('../../src/routes/public.js');
    const labels = await pageLabels(['/about/reports', '/share']);
    // DECISIONS §152: /about/reports answers 301 to Accountability, so it is no longer
    // counted, but the days it was a page still show by name.
    assert.equal(labels.get('/about/reports'), 'Reports and documents (now on Accountability)');
    assert.equal(countablePath('/about/reports'), null);
    assert.ok(!FIXED_PUBLIC_PATHS.includes('/about/reports'));
    assert.equal(labels.get('/share'), 'Share page');
    const all = await pageLabels([...FIXED_PUBLIC_PATHS]);
    assert.deepEqual(FIXED_PUBLIC_PATHS.filter((p) => !all.has(p)), [], 'no fixed page shows as a bare address');
  });
});
