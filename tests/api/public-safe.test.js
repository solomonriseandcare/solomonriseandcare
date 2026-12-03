// The public-safe projection (D6, F9: src/services/public-safe.js), the only source for
// project update emails, the quarterly report and flyers. Seeded with everything that
// must never leave the staff side (notes, GPS, about_name, review comments, an exact
// point and address, a pending entry, a private indicator, an unusable photo, example
// projects, consent names), then every output is searched as a string, with
// show_example_projects off and on. The forAi shape has no person's name and no media
// id. The project page's updates (the moved loadUpdates) keep their own example rule.
//
// Why one projection: emails, the quarterly report and flyers leave the website, so
// they are built only from src/services/public-safe.js, which selects named public
// columns of live, real projects. One place to audit instead of every sender.
// Set-up: createTestApp with the demo seed. before() makes one demo project real and
// plants markers in every staff-only place: a note, a review comment, an about_name,
// GPS, an exact point and street address (SECRETS and NUMBERS below), a pending entry,
// a private indicator's value, an unreviewed photo, and a named consenter. Each test
// then serialises the outputs to JSON and searches for every marker as a plain string,
// so a leak through any field, nested object or new property is caught.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const ps = await import('../../src/services/public-safe.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');

const SLUG = 'solar-classroom-and-teacher-training';
const SECRETS = ['SECRET-NOTE-7731', 'SECRET-ABOUT-7731', 'SECRET-REVIEW-7731', 'SECRET-ADDRESS-7731', 'SECRET-PENDING-7731', 'Consenter Kwaimani'];
const NUMBERS = ['9.437731', '159.97731', '9.437712', '159.977312', '7731.5'];
const SUBJECT = 'Merelyn Tobo';
let real;
let otherNames;
let pendingId;
let unusableMediaId;
let privateMetric;

async function setSetting(key, value) {
  await db.raw(`insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
  clearSettingsCache();
}

before(async () => {
  real = await db('projects').where({ slug: SLUG }).first('id', 'name');
  otherNames = await db('projects').whereNot({ id: real.id }).pluck('name');
  const reportIds = await db('field_reports').where({ project_id: real.id }).pluck('id');
  const story = await db('stories').where({ project_id: real.id }).first('id', 'consent_record_id', 'published_version_id');

  // One real project (the rest stay example data), as on production.
  await db('projects').where({ id: real.id }).update({ is_example: false, exact_lat: -9.437712, exact_lon: 159.977312, address: 'SECRET-ADDRESS-7731 Kukum Highway' });
  await db('field_reports').whereIn('id', reportIds).update({ is_example: false });
  await db('media').whereIn('report_id', reportIds).update({ is_example: false });
  await db('stories').where({ project_id: real.id }).update({ is_example: false });
  await db('consent_records').where({ id: story.consent_record_id }).update({ is_example: false, allows_name: true, subject_name: SUBJECT, consenter_name: 'Consenter Kwaimani' });
  await db('consent_records').whereIn('report_id', reportIds).update({ is_example: false });
  await db('story_versions').where({ id: story.published_version_id }).update({ title: `${SUBJECT}'s classroom`, body: `Merelyn said the solar lights help. Tobo family thanks the team. ${SUBJECT} studies at night now.` });
  await setSetting('show_example_data', false);

  // Staff-only details on the approved entries.
  await db('field_reports')
    .whereIn('id', reportIds)
    .whereNot('entry_type', 'story')
    .update({ note: 'SECRET-NOTE-7731 talked to the chief', review_comment: 'SECRET-REVIEW-7731', gps_lat: -9.437731, gps_lon: 159.97731, gps_accuracy_m: 5, gps_status: 'captured' });
  // about_name belongs to story entries only (field_reports_about_name_only_stories).
  await db('field_reports').whereIn('id', reportIds).where('entry_type', 'story').update({ about_name: 'SECRET-ABOUT-7731', note: 'SECRET-NOTE-7731 the story as typed' });
  // An approved entry with a field photo, picked by id (examples-requests 11: heap order
  // with phase 10's rows often gave one without a photo).
  const approved = await db('field_reports as fr')
    .whereIn('fr.id', reportIds)
    .where({ 'fr.status': 'approved' })
    .whereNot('fr.entry_type', 'story')
    .whereExists(db('media as m').whereRaw('m.report_id = fr.id').where('m.kind', 'field_photo'))
    .orderBy('fr.id')
    .first('fr.*');

  // A pending entry.
  pendingId = randomUUID();
  await db('field_reports').insert({ ...approved, id: pendingId, status: 'pending_review', reviewed_by: null, reviewed_at: null, review_comment: null, note: 'SECRET-PENDING-7731', created_at: undefined, updated_at: undefined });

  // A public, real indicator on an approved entry (the seed's are example indicators).
  const peopleServed = await db('metric_definitions').where({ key: 'people_served' }).first('id');
  await db('field_metric_values').insert({ report_id: approved.id, metric_definition_id: peopleServed.id, value: 42 }).onConflict(['report_id', 'metric_definition_id']).merge();

  // A private indicator recorded on an approved entry.
  privateMetric = await db('metric_definitions as md').leftJoin('metric_definition_versions as v', 'v.id', 'md.published_version_id').where('md.is_public', false).first('md.id', 'md.key', 'v.label');
  await db('field_metric_values').insert({ report_id: approved.id, metric_definition_id: privateMetric.id, value: 7731.5 }).onConflict(['report_id', 'metric_definition_id']).merge();

  // A photo the website may not show (not reviewed).
  const usable = await db('media').where({ report_id: approved.id, kind: 'field_photo' }).first('*');
  unusableMediaId = randomUUID();
  await db('media').insert({ ...usable, id: unusableMediaId, sha256: randomBytes(32).toString('hex'), review_status: 'pending', created_at: undefined, updated_at: undefined });
});

// Every output of the projection in one object, for one string search.
async function everything() {
  const projects = await ps.listPublicProjects();
  const ids = projects.map((p) => p.id);
  return {
    projects,
    figures: Object.fromEntries(await ps.projectFigures(ids)),
    org: await ps.organisationFigures(),
    goals: Object.fromEntries(await ps.goalProgress(ids)),
    updates: await ps.listApprovedUpdates(ids),
    stories: await ps.listPublicStories(),
    facts: await ps.collectFacts({ periodStart: '2000-01-01', periodEnd: '2100-12-31' }),
    ai: await ps.forAi({ periodStart: '2000-01-01', periodEnd: '2100-12-31' }),
  };
}

// Fails with a message naming exactly what leaked and where.
function assertClean(json, label) {
  for (const s of SECRETS) assert.ok(!json.includes(s), `${label}: "${s}" leaked`);
  for (const n of NUMBERS) assert.ok(!json.includes(n), `${label}: ${n} leaked`);
  assert.ok(!json.includes(pendingId), `${label}: the pending entry leaked`);
  assert.ok(!json.includes(unusableMediaId), `${label}: the unusable photo leaked`);
  assert.ok(!json.includes(`"${privateMetric.key}"`), `${label}: the private indicator's key leaked`);
  if (privateMetric.label) assert.ok(!json.includes(privateMetric.label), `${label}: the private indicator's label leaked`);
  for (const name of otherNames) assert.ok(!json.includes(name), `${label}: example project "${name}" leaked`);
}

describe('nothing staff-only and no example data, whichever example switch is on', () => {
  for (const on of [false, true]) {
    test(`show_example_projects ${on ? 'on' : 'off'}`, async () => {
      await setSetting('show_example_projects', on);
      const out = await everything();
      // It does return the real project's public facts.
      assert.deepEqual(out.projects.map((p) => p.name), [real.name]);
      assert.equal(out.projects[0].url.endsWith(`/projects/${SLUG}`), true);
      assert.ok(out.updates.length >= 1, 'approved updates');
      assert.ok(out.updates.every((u) => u.projectId === Number(real.id)));
      assert.ok(out.updates.some((u) => u.photos.length > 0), 'a usable photo');
      assert.equal(out.stories.length, 1);
      assert.equal(out.stories[0].name, SUBJECT, 'the name the site shows (consent allows it)');
      assert.equal(out.facts.projects.length, 1);
      assert.ok(out.figures[real.id].some((f) => f.key === 'people_served' && f.value === 42), 'the public figure');
      assert.ok(out.org.some((f) => f.key === 'people_served'), 'the organisation-wide figure');
      assertClean(JSON.stringify({ ...out, ai: null }), `public shape (examples ${on})`);
      assertClean(JSON.stringify(out.ai), `forAi (examples ${on})`);
    });
  }

  test('a draft or deleted project leaves the projection', async () => {
    await db('projects').where({ id: real.id }).update({ is_published: false, is_draft: true });
    assert.deepEqual(await ps.listPublicProjects(), []);
    assert.deepEqual(await ps.listApprovedUpdates([real.id]), []);
    await db('projects').where({ id: real.id }).update({ is_draft: false, deleted_at: db.fn.now() });
    assert.deepEqual(await ps.listPublicProjects(), []);
    assert.deepEqual(await ps.listPublicStories(), []);
    await db('projects').where({ id: real.id }).update({ deleted_at: null, is_published: true });
    assert.equal((await ps.listPublicProjects()).length, 1);
  });

  test('includeExamples can only be false', async () => {
    await assert.rejects(ps.listPublicProjects({ includeExamples: true }), TypeError);
    await assert.rejects(ps.organisationFigures({ includeExamples: true }), TypeError);
    await assert.rejects(ps.listApprovedUpdates([real.id], { includeExamples: true }), TypeError);
  });
});

// A static check of the column lists the projection selects: none may be a
// staff-only column (two consent name columns are allowed in because they only feed
// the name rule and the AI scrubber, proven clean above).
describe('the selected columns', () => {
  test('no list selects a staff-only column', () => {
    // c.subject_name and c.consenter_name feed publicNameFor (the name the site shows)
    // and the forAi scrubber only; the tests above prove neither leaves raw.
    const FED_TO_PUBLIC_NAME = new Set(['c.subject_name', 'c.consenter_name']);
    for (const [list, columns] of Object.entries(ps.SELECTED_COLUMNS)) {
      for (const col of columns) {
        if (FED_TO_PUBLIC_NAME.has(col)) continue;
        const name = col.split('.').pop();
        assert.ok(!ps.STAFF_ONLY_COLUMNS.includes(name), `${list} selects ${col}`);
      }
    }
    for (const col of ['note', 'about_name', 'review_comment', 'gps_lat', 'gps_lon', 'exact_lat', 'exact_lon', 'address']) {
      assert.ok(ps.STAFF_ONLY_COLUMNS.includes(col), col);
    }
  });
});

// What is sent to the AI: no person's name, no id of any kind, and every number as
// a token ([F1], [C1]) so the draft can be checked against the facts afterwards.
// scrubNames replaces whole names and their whole-word parts; a longer word that
// merely starts with a name (Merelynne) is kept, a known limit of this simple rule.
describe('the forAi shape (R14)', () => {
  test('no person’s name, no media or entry id, numbers only as tokens', async () => {
    await setSetting('show_example_projects', false);
    const ai = await ps.forAi({ periodStart: '2000-01-01', periodEnd: '2100-12-31' });
    const json = JSON.stringify(ai);
    for (const part of ['Merelyn', 'Tobo', 'Kwaimani', 'Consenter']) assert.ok(!json.includes(part), `"${part}" reached the AI shape`);
    assert.doesNotMatch(json, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'no uuid (photo, entry or story id)');
    assert.ok(!/"(photos|mediaId|id|name)"\s*:/.test(json.replace(/"name":"[^"]*","area"/g, '')), 'no photo list, id or person name field');
    const story = ai.projects[0].stories[0];
    assert.match(story.title, /a community member's classroom/);
    assert.match(story.body, /^a community member said the solar lights help\. a community member family/);
    assert.ok(ai.figures.length > 0);
    for (const f of ai.figures) {
      assert.match(f.token, /^\[F\d+\]$/);
      assert.equal(typeof f.label, 'string');
      assert.ok('meaning' in f && 'asOf' in f && 'value' in f);
    }
    for (const c of ai.counts) assert.match(c.token, /^\[C\d+\]$/);
    assert.equal(ai.projects[0].name, real.name);
    assert.ok(ai.projects[0].figureTokens.every((t) => ai.figures.some((f) => f.token === t)));
    assert.ok(ai.counts.some((c) => c.token === ai.projects[0].updatesToken));
  });

  test('scrubNames removes whole names and their parts, case-insensitively, as whole words', () => {
    assert.equal(ps.scrubNames('MERELYN met Tobo; Merelynne stayed.', ['Merelyn Tobo']), 'a community member met a community member; Merelynne stayed.');
    assert.equal(ps.scrubNames('Merelyn Tobo smiled', ['Merelyn Tobo']), 'a community member smiled');
    assert.equal(ps.scrubNames('Al and Bo came', ['Al Bo']), 'Al and Bo came', 'parts under three letters are kept');
    assert.equal(ps.scrubNames('', ['x']), '');
  });
});

describe('the project page keeps its updates (the loadUpdates move)', () => {
  test('{ site: true } uses the page’s own example rule and no project check', async () => {
    const example = await db('projects').where({ slug: 'books-by-canoe' }).first('id');
    await setSetting('show_example_data', false);
    assert.deepEqual(await ps.listApprovedUpdates([example.id], { site: true }), []);
    await setSetting('show_example_data', true);
    const shown = await ps.listApprovedUpdates([example.id], { site: true });
    assert.ok(shown.length > 0);
    assert.ok(shown.every((u) => u.isExample));
    // Emails never take example updates, whatever the switch.
    assert.deepEqual(await ps.listApprovedUpdates([example.id]), []);
    await setSetting('show_example_data', false);
  });

  test('the approval window selects by reviewed_at', async () => {
    const all = await ps.listApprovedUpdates([real.id]);
    assert.ok(all.length > 0);
    const latest = all.map((u) => u.approvedAt).sort((a, b) => b - a)[0];
    assert.deepEqual(await ps.listApprovedUpdates([real.id], { approvedAfter: latest }), []);
    assert.equal((await ps.listApprovedUpdates([real.id], { approvedThrough: latest })).length, all.length);
  });
});
