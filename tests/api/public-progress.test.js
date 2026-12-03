// A project's progress on the public website (brief §3, 2.3.5; DECISIONS "Project
// progress: a goal or ongoing"; MASTER_PLAN §3.20, orchestrator amendment I3): on the
// Our work cards, Our impact's cards and the project page's Progress card.
//   * A project working toward a goal shows "{count} of {target} {what}" with a
//     <progress> bar (and "by {month}" with a target date): the approved total for an
//     indicator that adds up, the latest approved value otherwise. Entries waiting for
//     review, sent back or withdrawn never count.
//   * Without a goal the line follows the status: "Ongoing since {year}" (active or
//     paused) with the latest approved update's date, "Completed", or "Progress not
//     measured yet" (planned), these two with no date on Our impact or the project
//     page (DECISIONS §71, §49). No bar.
//   * Every word is a CMS block; the bar is named by its words.
// Also here: retired tags leave the website, and the field updates carousel shows a
// photos-only entry only with a photo the website may use.
//
// Goals are set by writing the columns the admin's Progress section writes, so these
// tests pin what the public sees whichever screen set them.
//
// Set-up: one app and database for the file; nobody signs in except for the two
// editor-view checks. Projects, metrics, goals and entries are written straight to
// the tables with unique slugs and keys, so each test builds its own project and
// never depends on another test's rows. Every assertion reads the same project in its
// three public places (places() below), so the three can never drift apart.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { impactCards, impactPages } from '../helpers/impact.js';

const { request, db } = await createTestApp();
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');

// Parse helpers: fetch a page that must answer 200, and an element's visible text
// with white space collapsed.
const html = (res) => parse(res.text, { comment: false });
const get = async (path, cookie) => {
  const r = request.get(path);
  if (cookie) r.set('Cookie', cookie);
  return html(await r.expect(200));
};
const text = (el) => el?.text.replace(/\s+/g, ' ').trim() ?? null;

async function setShowExamples(on) {
  await db('settings').insert({ key: 'show_example_data', value: JSON.stringify(on) }).onConflict('key').merge();
}

// ctx holds the two user ids entries point at; seq makes slugs and keys unique.
const ctx = {};
let seq = 0;

async function makeProject({ focusKey = 'water', status = 'active', isExample = false, startDate = '2026-01-05' } = {}) {
  seq += 1;
  const slug = `progress-${seq}-${randomBytes(3).toString('hex')}`;
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: focusKey }).first('id');
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Project ${slug}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: `Area of ${slug}`,
      status,
      start_date: startDate,
      is_published: true,
      is_example: isExample,
    })
    .returning('id');
  return { id: p.id, slug };
}

// A metric with its published label. isPublic false means "not on Our impact", which
// the goal test below shows does not hide a goal built on it.
async function makeMetric({ isPublic = true, aggregation = 'sum', period = 'all_time', unit = 'stations', label, isExample = false } = {}) {
  seq += 1;
  const key = `progress_metric_${seq}`;
  const [m] = await db('metric_definitions')
    .insert({ key, unit, value_type: 'integer', aggregation, period, is_public: isPublic, approved_at: isPublic ? db.fn.now() : null, is_example: isExample })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: label ?? `Wash stations ${seq}`, definition_text: `What ${key} means.`, dedupe_rule_text: null })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return { id: m.id, key, label: label ?? `Wash stations ${seq}` };
}

/** The goal as the admin's Progress section saves it (projects columns). */
async function setGoal(projectId, metricId, target, goalDate = null) {
  await db('project_indicators').insert({ project_id: projectId, metric_definition_id: metricId, required: false, sort_order: 1 }).onConflict(['project_id', 'metric_definition_id']).ignore();
  await db('projects').where({ id: projectId }).update({ progress_mode: 'goal', goal_metric_id: metricId, goal_target: target, goal_date: goalDate });
}

// A field entry as the phone sends it. status 'needs_changes' carries a comment, as
// the database requires for a sent-back entry.
async function entry({ projectId, visitDate = '2026-03-10', status = 'pending_review', values = {}, isExample = false, entryType = 'visit' }) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: entryType,
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'approved' ? ctx.reviewer : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    review_comment: status === 'needs_changes' ? 'Please check the count.' : null,
    client_app_version: 'test',
    is_example: isExample,
  });
  const rows = Object.entries(values).map(([metricId, value]) => ({ report_id: id, metric_definition_id: Number(metricId), value }));
  if (rows.length) await db('field_metric_values').insert(rows);
  return id;
}

// Moves an entry through review the way the review screen does.
const setStatus = (id, status) =>
  db('field_reports')
    .where({ id })
    .update({ status, reviewed_by: ctx.reviewer, reviewed_at: new Date(), review_comment: status === 'needs_changes' ? 'Please check the count.' : null });

/** The Our work page of the project's pillar. */
async function ourWorkOf(projectId, cookie) {
  const { page_slug: slug } = await db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .where('p.id', projectId)
    .first('pl.page_slug');
  return get(`/our-work/${slug}`, cookie);
}

/** The three places a project's progress shows: its Our work card, its Our impact card, its page's Progress card. */
async function places(project) {
  const card = (await ourWorkOf(project.id)).querySelector(`.project-card[data-cms-source="project:${project.id}"]`);
  // On whichever page of Our impact's list it falls (12 cards a page, DECISIONS §154).
  const impact = (await impactCards(request)).find((c) => c.getAttribute('data-cms-source') === `project:${project.id}`);
  const page = (await get(`/projects/${project.slug}`)).querySelector('[aria-labelledby="project-progress-heading"]');
  assert.ok(card && impact && page, 'the project is on Our work, Our impact and its own page');
  return { card, impact, page };
}

// The <progress> element's value and max, or null when the card has no bar.
const bar = (scope) => {
  const el = scope.querySelector('progress');
  return el ? { value: el.getAttribute('value'), max: el.getAttribute('max') } : null;
};

before(async () => {
  const users = await db('users')
    .insert([
      { email: `progress-field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `progress-reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
});

// Goal mode: the words "{count} of {target} {what}" and a bar. Only approved entries
// count; a sum adds them, any other aggregation shows the latest approved value.
describe('a project working toward a goal', () => {
  test('"105 of 150 …" with a bar: approved entries only, everywhere the project shows', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Wash stations built' });
    await setGoal(project.id, metric.id, 150);
    const a = await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 60 } });
    const b = await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 45 }, visitDate: '2026-04-02' });
    const waiting = await entry({ projectId: project.id, values: { [metric.id]: 20 } });

    for (const [where, scope] of Object.entries(await places(project))) {
      assert.equal(text(scope.querySelector('.progress__label')), '105 of 150 wash stations built', `${where}: the approved total of the goal`);
      assert.deepEqual(bar(scope), { value: '105', max: '150' }, `${where}: the bar`);
      const progress = scope.querySelector('progress');
      const label = scope.querySelector('.progress__label');
      assert.equal(progress.getAttribute('aria-labelledby'), label.getAttribute('id'), `${where}: the bar is named by its words`);
      assert.equal(scope.querySelector('.progress__meta'), null, `${where}: no last-update line under a bar`);
    }

    // The staff reading and the public one agree, and match the project's Results figure.
    const view = await db('v_project_goal_progress').where({ project_id: project.id }).first();
    assert.equal(Number(view.goal_total), 105);
    assert.equal(Number(view.public_goal_total), 105);
    assert.equal(view.goal_pct, 70);
    const results = await db('v_project_results').where({ project_id: project.id, metric_definition_id: metric.id }).first();
    if (results) assert.equal(Number(results.value), 105, 'the bar and the Results figure agree');

    // Sending one back or withdrawing it lowers the total; approving the waiting one raises it.
    await setStatus(b, 'needs_changes');
    assert.equal(text((await places(project)).card.querySelector('.progress__label')), '60 of 150 wash stations built');
    await setStatus(a, 'withdrawn');
    assert.deepEqual(bar((await places(project)).card), { value: '0', max: '150' }, 'nothing approved: an empty bar');
    await setStatus(waiting, 'approved');
    assert.equal(text((await places(project)).page.querySelector('.progress__label')), '20 of 150 wash stations built');
  });

  test('a target date reads "by {month}" in its own block', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Families helped' });
    await setGoal(project.id, metric.id, 40, '2027-12-01');
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 12 } });
    for (const [where, scope] of Object.entries(await places(project))) {
      assert.equal(text(scope.querySelector('.progress__label')), '12 of 40 families helped by December 2027', where);
      assert.equal(text(scope.querySelector('[data-cms-key="project_card.progress_goal_by"]')), 'by December 2027', where);
    }
  });

  test('past the target: the words keep the true total, the bar is full', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Tanks installed' });
    await setGoal(project.id, metric.id, 150);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 160 } });
    const { card } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '160 of 150 tanks installed');
    assert.deepEqual(bar(card), { value: '150', max: '150' });
    assert.equal((await db('v_project_goal_progress').where({ project_id: project.id }).first()).public_goal_pct, 100);
  });

  test('an indicator that does not add up shows its latest approved value', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ aggregation: 'latest', period: 'month', label: 'Children enrolled' });
    await setGoal(project.id, metric.id, 80);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 30 }, visitDate: '2026-02-01' });
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 25 }, visitDate: '2026-03-01' });
    await entry({ projectId: project.id, values: { [metric.id]: 70 }, visitDate: '2026-04-01' });
    const { card } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '25 of 80 children enrolled', 'the newest approved value, not a sum or the waiting one');
    assert.deepEqual(bar(card), { value: '25', max: '80' });
  });

  test('a percentage goal keeps its percent signs', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ unit: 'percent', aggregation: 'latest', period: 'month', label: 'School attendance' });
    await setGoal(project.id, metric.id, 90);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 85 } });
    const { card } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '85% of 90% school attendance');
    assert.deepEqual(bar(card), { value: '85', max: '90' });
  });

  test('setting a goal is the public statement: the bar shows even for an indicator not on the website', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ isPublic: false, label: 'Meals served' });
    await setGoal(project.id, metric.id, 500);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 120 } });
    const { card } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '120 of 500 meals served');
  });

  test('a real project whose total rests on a sample entry is badged, and the entry vanishes with the setting', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Latrines built' });
    await setGoal(project.id, metric.id, 10);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 2 } });
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 3 }, isExample: true, visitDate: '2026-04-01' });
    await setShowExamples(true);
    let { card, impact, page } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '5 of 10 latrines built');
    for (const scope of [card, impact, page]) assert.ok(scope.querySelector('[data-cms-key="global.example_badge"]'), 'the Example badge');
    await setShowExamples(false);
    try {
      ({ card, impact, page } = await places(project));
      assert.equal(text(card.querySelector('.progress__label')), '2 of 10 latrines built', 'as if the sample entry did not exist');
      for (const scope of [card, impact, page]) assert.equal(scope.querySelector('[data-cms-key="global.example_badge"]'), null);
    } finally {
      await setShowExamples(true);
    }
  });
  test('a goal on an example indicator is hidden with the rest of the example data', async () => {
    const project = await makeProject({ startDate: '2025-02-01' });
    const metric = await makeMetric({ label: 'Sample people reached', isExample: true });
    await setGoal(project.id, metric.id, 50);
    await entry({ projectId: project.id, status: 'approved', values: { [metric.id]: 7 } });
    await setShowExamples(true);
    let { card } = await places(project);
    assert.equal(text(card.querySelector('.progress__label')), '7 of 50 sample people reached');
    assert.ok(card.querySelector('[data-cms-key="global.example_badge"]'), 'badged while examples are shown');
    await setShowExamples(false);
    try {
      for (const [where, scope] of Object.entries(await places(project))) {
        assert.equal(text(scope.querySelector('.progress__label')), 'Ongoing since 2025', where);
        assert.equal(scope.querySelector('progress'), null, `${where}: no bar`);
        assert.equal(scope.querySelector('[data-cms-key="global.example_badge"]'), null, `${where}: no Example badge while examples are off`);
        assert.ok(!scope.text.includes('sample people reached'), `${where}: the example indicator is not named`);
      }
    } finally {
      await setShowExamples(true);
    }
  });
});

// Ongoing mode: the line follows the project's status and never shows a bar. Only
// active or paused projects show the date of their latest approved update.
describe('a project without a goal', () => {
  test('active: "Ongoing since {year}" and, on Our impact and its page, the latest approved update', async () => {
    const project = await makeProject({ startDate: '2025-06-01' });
    await entry({ projectId: project.id, status: 'approved', visitDate: '2026-03-10' });
    await entry({ projectId: project.id, visitDate: '2026-04-10' });
    const { card, impact, page } = await places(project);
    for (const [where, scope] of Object.entries({ card, impact, page })) {
      assert.equal(text(scope.querySelector('.progress__label')), 'Ongoing since 2025', where);
      assert.equal(scope.querySelector('progress'), null, `${where}: no bar`);
    }
    for (const [where, scope] of Object.entries({ impact, page })) {
      assert.equal(text(scope.querySelector('.progress__meta')), 'Last approved update Mar 10, 2026', `${where}: the latest approved update`);
    }
    // Our work cards keep their own last-update line, printed once.
    assert.equal(card.querySelector('.progress__meta'), null);
    assert.equal(card.querySelectorAll('[data-cms-key="project_card.last_update"]').length, 1);
    assert.equal(text(card.querySelector('[data-cms-key="project_card.last_update"]')), 'Last approved update Mar 10, 2026');
  });

  test('paused reads ongoing; completed says "Completed"; planned says progress is not measured yet', async () => {
    // Each has an approved entry: only "Ongoing" (active or paused) shows its date on
    // Our impact and the project page (DECISIONS §71; §49 for the others).
    const paused = await makeProject({ status: 'paused' });
    await entry({ projectId: paused.id, status: 'approved', visitDate: '2026-03-10' });
    const still = await places(paused);
    assert.equal(text(still.card.querySelector('.progress__label')), 'Ongoing since 2026');
    for (const [where, scope] of Object.entries({ impact: still.impact, page: still.page })) {
      assert.equal(text(scope.querySelector('.progress__label')), 'Ongoing since 2026', where);
      assert.equal(text(scope.querySelector('.progress__meta')), 'Last approved update Mar 10, 2026', `${where}: paused keeps its last update`);
    }

    const completed = await makeProject({ status: 'completed' });
    await entry({ projectId: completed.id, status: 'approved', visitDate: '2026-03-10' });
    const done = await places(completed);
    assert.equal(done.card.querySelector('.progress'), null, 'the Our work card’s status badge already says so');
    assert.equal(text(done.card.querySelector('[data-cms-key="project_card.status.completed"]')), 'Completed');
    for (const [where, scope] of Object.entries({ impact: done.impact, page: done.page })) {
      assert.equal(text(scope.querySelector('.progress__label')), 'Completed', where);
      assert.equal(scope.querySelector('.progress__meta'), null, `${where}: no last-update line under "Completed"`);
      assert.equal(scope.querySelector('[data-cms-key="project_card.last_update"]'), null, `${where}: no last-update block`);
    }

    const planned = await makeProject({ status: 'planned' });
    await entry({ projectId: planned.id, status: 'approved', visitDate: '2026-03-10' });
    const later = await places(planned);
    for (const scope of Object.values(later)) {
      assert.equal(text(scope.querySelector('.progress__label')), 'Progress not measured yet');
      assert.equal(scope.querySelector('progress'), null);
    }
    for (const [where, scope] of Object.entries({ impact: later.impact, page: later.page })) {
      assert.equal(scope.querySelector('.progress__meta'), null, `${where}: no last-update line under "Progress not measured yet"`);
      assert.equal(scope.querySelector('[data-cms-key="project_card.last_update"]'), null, `${where}: no last-update block`);
    }
  });

  test('switching a goal back to ongoing removes the bar', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Gardens planted' });
    await setGoal(project.id, metric.id, 12);
    assert.ok((await places(project)).card.querySelector('progress'));
    await db('projects').where({ id: project.id }).update({ progress_mode: 'ongoing', goal_metric_id: null, goal_target: null, goal_date: null });
    const { card } = await places(project);
    assert.equal(card.querySelector('progress'), null);
    assert.equal(text(card.querySelector('.progress__label')), 'Ongoing since 2026');
  });
});

// The words come from CMS blocks with tokens filled in, the bar is named by its
// own label (aria-labelledby, unique per card) and user text is always escaped.
describe('words and markup', () => {
  test('every word is a CMS block with its tokens filled; each Our impact card has one progress block with its own id', async () => {
    // One project of each kind, so the check holds whichever tests ran before it.
    const goal = await makeProject();
    const metric = await makeMetric({ label: 'Desks built' });
    await setGoal(goal.id, metric.id, 30, '2027-03-01');
    await entry({ projectId: (await makeProject()).id, status: 'approved' });
    await makeProject({ status: 'completed' });
    await makeProject({ status: 'planned' });
    // Every card on every page of the list (12 cards a page, DECISIONS §154): these
    // projects can fall on any page.
    const pages = await impactPages(request);
    const cards = pages.flatMap((doc) => doc.querySelectorAll('.impact-card'));
    assert.ok(cards.length >= 4);
    for (const kind of ['progress_goal', 'progress_goal_by', 'progress_ongoing', 'status.completed', 'progress_none', 'last_update']) {
      assert.ok(pages.some((doc) => doc.querySelector(`.impact-card .progress [data-cms-key="project_card.${kind}"]`)), `Our impact shows project_card.${kind}`);
    }
    const ids = new Set();
    for (const card of cards) {
      const blocks = card.querySelectorAll('.progress');
      assert.equal(blocks.length, 1, 'one progress block per card');
      const label = blocks[0].querySelector('.progress__label');
      ids.add(label.getAttribute('id'));
      for (const child of label.childNodes) {
        if (child.nodeType === 3) assert.equal(child.text.trim(), '', 'no words outside a CMS block');
        else assert.ok(REGISTRY_BY_KEY.has(child.getAttribute('data-cms-key')), `${child.getAttribute('data-cms-key')} is a declared block`);
      }
    }
    assert.equal(ids.size, cards.length, 'unique ids, so each bar names its own words');
    for (const key of ['project_card.progress_goal', 'project_card.progress_goal_by', 'project_card.progress_ongoing', 'project.updates.type.photos']) {
      assert.ok(REGISTRY_BY_KEY.has(key), `${key} is declared`);
    }
    for (const key of ['project_card.progress_completion', 'project_card.progress_on_schedule', 'project_card.next_due']) {
      assert.ok(!REGISTRY_BY_KEY.has(key), `${key} is retired`);
    }
    assert.equal(REGISTRY_BY_KEY.get('project_card.progress_goal').default, '{count} of {target} {what}');
    assert.equal(REGISTRY_BY_KEY.get('project_card.progress_ongoing').default, 'Ongoing since {year}');
  });

  // The server filters (DECISIONS §154): a card the filter leaves out is not drawn at
  // all, and every card it keeps, on every page, carries its progress.
  test('Our impact’s tag filter draws only the tagged cards, each with its progress', async () => {
    const project = await makeProject();
    const untagged = await makeProject(); // untagged, so the filter leaves it out
    const tag = await db('project_tags').whereNull('retired_at').orderBy('id').first('id', 'slug');
    await db('project_tag_links').insert({ project_id: project.id, tag_id: tag.id }).onConflict(['project_id', 'tag_id']).ignore();
    const cards = await impactCards(request, { tag: tag.slug });
    const sources = cards.map((c) => c.getAttribute('data-cms-source'));
    assert.ok(sources.includes(`project:${project.id}`), 'the tagged project is listed');
    assert.ok(!sources.includes(`project:${untagged.id}`), 'the untagged one is not drawn');
    for (const card of cards) {
      assert.ok(!card.hasAttribute('hidden'), 'no card is drawn hidden');
      assert.ok(card.getAttribute('data-tags').split(' ').includes(tag.slug));
      assert.ok(card.querySelector('.progress'));
    }
  });

  test('an indicator name with markup is printed as text, for visitors and in the editor', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Wells <img src=x id=goal-xss> dug' });
    await setGoal(project.id, metric.id, 9);
    const { cookie } = await signedInCookie(['admin']);
    for (const [who, path, c] of [
      ['visitor', `/projects/${project.slug}`, null],
      ['editor', `/projects/${project.slug}?edit=1`, cookie],
    ]) {
      const r = request.get(path);
      if (c) r.set('Cookie', c);
      const res = await r.expect(200);
      assert.equal(parse(res.text).querySelector('#goal-xss'), null, `${who}: no element from the label`);
      assert.ok(res.text.includes('&lt;img src=x id=goal-xss&gt;'), `${who}: the label is escaped`);
    }
  });

  test('the website editor (?edit=1) marks the progress words as editable blocks', async () => {
    const project = await makeProject();
    const metric = await makeMetric({ label: 'Roofs fixed' });
    await setGoal(project.id, metric.id, 20, '2027-06-01');
    const { cookie } = await signedInCookie(['admin']);
    const doc = await get(`/projects/${project.slug}?edit=1`, cookie);
    const scope = doc.querySelector('[aria-labelledby="project-progress-heading"]');
    assert.ok(scope.querySelector('[data-cms-key="project_card.progress_goal"]'));
    assert.ok(scope.querySelector('[data-cms-key="project_card.progress_goal_by"]'));
  });
});

// Tags and the field updates carousel. A retired tag must vanish everywhere; an
// update card needs a usable photo or a public figure, so the carousel never shows an
// empty card or a private number.
describe('tags and field updates', () => {
  test('a retired tag leaves the cards, the project page and Our impact’s filter', async () => {
    const project = await makeProject();
    const [tag] = await db('project_tags').insert({ name: 'Retiring soon', slug: `retiring-${randomBytes(3).toString('hex')}`, sort_order: 99 }).returning(['id', 'slug']);
    await db('project_tag_links').insert({ project_id: project.id, tag_id: tag.id });
    const pill = `[data-cms-source="project_tag:${tag.id}"]`;
    let { card, impact } = await places(project);
    assert.ok(card.querySelector(pill) && impact.querySelector(pill), 'shown while in use');
    assert.ok((await get(`/projects/${project.slug}`)).querySelector(`.page-hero ${pill}`));

    await db('project_tags').where({ id: tag.id }).update({ retired_at: new Date() });
    ({ card, impact } = await places(project));
    assert.equal(card.querySelector(pill), null, 'Our work card');
    assert.equal(impact.querySelector(pill), null, 'Our impact card');
    assert.equal((await get(`/projects/${project.slug}`)).querySelector(pill), null, 'project page');
    for (const doc of await impactPages(request)) {
      assert.equal(doc.querySelectorAll(`.impact-chip[data-tag="${tag.slug}"]`).length, 0, `${doc.path}: no filter chip`);
    }
  });

  test('every kind of entry the database allows, except stories and adjustments, has a public name in the carousel', async () => {
    // The carousel shows only kinds with a project.updates.type.<kind> block, so a kind
    // added to field_reports without one would quietly never appear on the website.
    // Adjustments (DECISIONS §159) are never public updates: the figure simply changes.
    const { rows } = await db.raw(
      `select pg_get_constraintdef(c.oid) as def
         from pg_constraint c
        where c.conrelid = 'field_reports'::regclass and c.contype = 'c'
          and pg_get_constraintdef(c.oid) like '%entry_type%'`,
    );
    const kinds = rows.flatMap((r) => [...r.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]));
    assert.ok(kinds.includes('visit') && kinds.includes('photos'), `the entry kinds are read (${kinds.join(', ')})`);
    for (const kind of kinds.filter((k) => k !== 'story' && k !== 'adjustment')) assert.ok(REGISTRY_BY_KEY.has(`project.updates.type.${kind}`), `${kind} has a public name`);
    assert.ok(!REGISTRY_BY_KEY.has('project.updates.type.story'), 'stories have their own consent and pages');
    assert.ok(!REGISTRY_BY_KEY.has('project.updates.type.adjustment'), 'adjustments are never public updates');
  });

  test('a photos-only entry is an update only with a photo the website may use; story entries never are', async () => {
    const project = await makeProject();
    const withPhoto = await entry({ projectId: project.id, status: 'approved', entryType: 'photos', visitDate: '2026-05-01' });
    const internalOnly = await entry({ projectId: project.id, status: 'approved', entryType: 'photos', visitDate: '2026-05-02' });
    const story = await entry({ projectId: project.id, status: 'approved', entryType: 'story', visitDate: '2026-05-03' });
    const photo = async (reportId, extra = {}) => {
      const [m] = await db('media')
        .insert({
          kind: 'field_photo',
          mime_type: 'image/jpeg',
          width: 1600,
          height: 1200,
          byte_size: 1000,
          sha256: randomBytes(32).toString('hex'),
          alt_text: 'A new tank',
          people_in_photo: 'none',
          report_id: reportId,
          review_status: 'approved',
          ...extra,
        })
        .returning('id');
      return m.id;
    };
    await photo(withPhoto);
    await photo(internalOnly, { keep_internal: true });

    const doc = await get(`/projects/${project.slug}`);
    const update = doc.querySelector(`.update-card[data-cms-source="field_report:${withPhoto}"]`);
    assert.ok(update, 'the photos entry with a usable photo');
    assert.equal(text(update.querySelector('[data-cms-key="project.updates.type.photos"]')), 'Photos');
    assert.ok(update.querySelector('figure img'));
    assert.equal(doc.querySelector(`[data-cms-source="field_report:${internalOnly}"]`), null, 'no card for internal photos only');
    assert.equal(doc.querySelector(`[data-cms-source="field_report:${story}"]`), null, 'stories have their own pages');
  });

  test('an entry of any kind with no usable photo and no public figure is not an update (final sweep DP-7)', async () => {
    const project = await makeProject();
    const open = await makeMetric({ label: 'Families served' });
    const closed = await makeMetric({ isPublic: false, label: 'Private count' });
    const withFigure = await entry({ projectId: project.id, status: 'approved', entryType: 'business_metrics', visitDate: '2026-06-01', values: { [open.id]: 12 } });
    const privateOnly = await entry({ projectId: project.id, status: 'approved', entryType: 'business_metrics', visitDate: '2026-06-02', values: { [closed.id]: 7 } });
    const bareVisit = await entry({ projectId: project.id, status: 'approved', entryType: 'visit', visitDate: '2026-06-03' });

    const doc = await get(`/projects/${project.slug}`);
    const card = doc.querySelector(`.update-card[data-cms-source="field_report:${withFigure}"]`);
    assert.ok(card, 'an entry with a public figure is an update');
    assert.match(text(card), /Families served/);
    assert.equal(doc.querySelector(`[data-cms-source="field_report:${privateOnly}"]`), null, 'only private numbers: no empty card');
    assert.equal(doc.querySelector(`[data-cms-source="field_report:${bareVisit}"]`), null, 'no photo, no figure: no empty card');
  });
});
