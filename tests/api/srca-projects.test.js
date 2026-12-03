// scripts/load-srca-projects.mjs on a database built like the demo site: SRCA's real
// programmes replace the example data, the deck's figures become approved baseline
// entries with their source, the remaining placeholders are filled, and a second run
// changes nothing.
//
// Set-up: createTestApp with the demo seed, so the database starts as the demo site
// did, then before() runs the loader's main() in-process with --apply as a real admin
// (and a content folder that does not exist, so no outside files are read). The
// expected programmes, blocks and figures come from scripts/srca-projects/data.js
// itself, so the test follows the data file when SRCA's words change. Why it matters:
// this is the script that put SRCA's real programmes on production, and it may be run
// again, so it must be safe to repeat and must never overwrite a person's edits.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { impactCards } from '../helpers/impact.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { createUser } = await import('../helpers/auth.js');
const { main } = await import('../../scripts/load-srca-projects.mjs');
const { PROJECTS, BLOCKS, AS_OF, CHANGE_NOTE } = await import('../../scripts/srca-projects/data.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const cms = await import('../../src/services/cms.js');

let admin;
let first;

before(async () => {
  await cms.syncRegistry();
  admin = await createUser({ roles: ['admin'] });
  first = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  clearSettingsCache();
  cms.clearCache();
});

test('example data is turned off and the eight programmes are published, tagged and real', async () => {
  assert.equal(first.applied, true);
  const setting = await db('settings').where({ key: 'show_example_data' }).first('value');
  assert.equal(JSON.parse(JSON.stringify(setting.value)), false);
  const rows = await db('projects').whereIn('slug', PROJECTS.map((p) => p.slug)).orderBy('id').select('slug', 'status', 'is_published', 'is_example', 'published_version_id');
  assert.deepEqual(rows.map((r) => r.slug), PROJECTS.map((p) => p.slug));
  for (const r of rows) {
    assert.equal(r.is_published, true, r.slug);
    assert.equal(r.is_example, false, r.slug);
    assert.ok(r.published_version_id, `${r.slug} has published text`);
  }
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.slug, r.status])), Object.fromEntries(PROJECTS.map((p) => [p.slug, p.status])));
  const tags = await db('project_tag_links as l').join('projects as p', 'p.id', 'l.project_id').join('project_tags as t', 't.id', 'l.tag_id').where('p.slug', 'local-building-crews').orderBy('t.sort_order').pluck('t.slug');
  assert.deepEqual(tags, ['basic-needs', 'job-creation']);
});

test('active programmes start their check-in plan today: nothing is overdue', async () => {
  const past = await db('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .join('projects as p', 'p.id', 'r.project_id')
    .whereIn('p.slug', PROJECTS.map((p) => p.slug))
    .where('c.due_date', '<', db.raw('srca_today()'))
    .count('* as n')
    .first();
  assert.equal(Number(past.n), 0);
});

test('the deck’s figures are public, each traceable to its baseline entry and source', async () => {
  const results = Object.fromEntries((await db('v_public_results').select('key', 'value', 'as_of_date', 'is_example')).map((r) => [r.key, r]));
  assert.equal(Number(results.people_served.value), 977 + 450 + 65);
  assert.equal(Number(results.employees.value), 110);
  assert.equal(results.people_served.as_of_date, AS_OF);
  assert.ok(Object.values(results).every((r) => !r.is_example), 'no example figure is public');
  const entries = await db('field_reports').where({ client_app_version: 'srca-program-data' }).select('status', 'note', 'is_example');
  assert.equal(entries.length, PROJECTS.filter((p) => p.figures.length).length);
  for (const e of entries) {
    assert.equal(e.status, 'approved');
    assert.match(e.note, /SR&C program data, November 2026/);
  }
});

test('the remaining placeholders are filled and no page shows example data', async () => {
  const blocks = await db('content_blocks').whereIn('key', BLOCKS.map((b) => b.key)).select('key', 'is_placeholder');
  assert.equal(blocks.length, BLOCKS.length);
  assert.deepEqual(blocks.filter((b) => b.is_placeholder).map((b) => b.key), []);

  for (const path of ['/', '/about/impact', '/projects/school-fees', '/our-work/job-creation', '/get-involved/donate', '/about/accountability']) {
    const res = await request.get(path).expect(200);
    assert.doesNotMatch(res.text, /badge--example/, `${path}: no Example badge`);
  }
  const impact = parse((await request.get('/about/impact').expect(200)).text);
  assert.deepEqual(impact.querySelectorAll('.impact-figure__number').map((n) => n.text), ['977', '105', '110']);
  // Every page of the list (12 cards a page, DECISIONS §154).
  assert.equal((await impactCards(request)).length, PROJECTS.length);
  const jobs = parse((await request.get('/our-work/job-creation').expect(200)).text);
  assert.match(jobs.querySelector('[data-cms-key="our_work.jobs.goals.body"]').text, /a job first, then a business/);
});

// Idempotence: every step of a second run reports an unchanged outcome.
test('a second run changes nothing', async () => {
  const again = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  const changed = again.steps.filter((s) => !['exists', 'recorded', 'pinned', 'same', 'same text', 'already off'].includes(s.outcome));
  assert.deepEqual(changed, []);
});

// The loader recognises its own earlier words (by its change note) and updates
// them, but a name or text a person changed since is reported "kept (edited)" and
// left alone.
test('a later run brings the loader’s own earlier words up to date and leaves a person’s edits alone', async () => {
  const projects = await import('../../src/services/projects.js');
  const pins = await import('../../src/services/pins.js');
  const wash = PROJECTS.find((p) => p.slug === 'wash-stations');
  const school = PROJECTS.find((p) => p.slug === 'school-fees');
  const row = (slug) => db('projects').where({ slug }).first();

  // As an earlier version of data.js left them: "WASH" in capitals and the old area.
  const w = await row('wash-stations');
  await db('projects').where({ id: w.id }).update({ name: 'WASH stations at family homes', area_label: 'Honiara and Guadalcanal' });
  await projects.saveProjectText(w.id, { summary: 'A WASH station gives a family water.', goals: wash.goals, coverMediaId: '' }, { user: admin, changeNote: CHANGE_NOTE });
  await projects.publishProjectText(w.id, { user: admin });
  const pin = await db('map_pins').where({ project_id: w.id }).whereNull('deleted_at').first();
  await pins.updatePin(pin.id, { cardTitle: 'WASH stations', updatedAt: new Date(pin.updated_at).toISOString(), changeNote: CHANGE_NOTE, status: 'published' }, { user: admin });
  const metric = await db('metric_definitions as md').join('metric_definition_versions as v', 'v.id', 'md.published_version_id').whereRaw("lower(v.label) = 'wash stations built'").first('md.id', 'v.id as versionId');
  await db('metric_definition_versions').where({ id: metric.versionId }).update({ label: 'WASH stations built' });
  // A person's own edits, which the loader must keep.
  const s = await row('school-fees');
  await db('projects').where({ id: s.id }).update({ name: 'School fees for every child' });
  await projects.saveProjectText(s.id, { summary: 'Staff wrote this.', goals: school.goals, coverMediaId: '' }, { user: admin, changeNote: 'Tidied by staff' });
  await projects.publishProjectText(s.id, { user: admin });

  const run = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  const outcome = (step, item) => run.steps.find((x) => x.step === step && x.item === item)?.outcome;
  assert.equal(outcome('project', wash.name), 'update details');
  assert.ok(run.steps.some((x) => x.step === 'project' && x.item === wash.name && x.outcome === 'write text'));
  assert.equal(outcome('map', wash.name), 'write card');
  assert.equal(outcome('number', 'Wash stations built'), 'write text');
  assert.equal(outcome('project', school.name), 'kept (edited)');

  const after = await row('wash-stations');
  assert.equal(after.name, 'Wash stations at family homes');
  assert.equal(after.area_label, wash.area);
  assert.equal((await db('project_versions').where({ id: after.published_version_id }).first()).summary, wash.summary);
  const card = await db('map_pins as m').join('map_pin_versions as v', 'v.id', 'm.published_version_id').where('m.id', pin.id).first('v.card_title');
  assert.equal(card.card_title, 'Wash stations');
  assert.equal((await db('metric_definitions as md').join('metric_definition_versions as v', 'v.id', 'md.published_version_id').where('md.id', metric.id).first('v.label')).label, 'Wash stations built');
  const kept = await row('school-fees');
  assert.equal(kept.name, 'School fees for every child', 'a name staff changed is kept');
  assert.equal((await db('project_versions').where({ id: kept.published_version_id }).first()).summary, 'Staff wrote this.');

  // And then it is settled.
  const again = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  const changed = again.steps.filter((x) => !['exists', 'recorded', 'pinned', 'same', 'same text', 'already off', 'kept (edited)'].includes(x.outcome));
  assert.deepEqual(changed, []);
});

test('the dry run is the default and writes nothing', async () => {
  const before = await db('audit_log').count('* as n').first();
  const dry = await main(['--as', admin.email], { log: () => {} });
  assert.equal(dry.applied, false);
  const after = await db('audit_log').count('* as n').first();
  assert.equal(Number(after.n), Number(before.n));
});
