// The web lane's late review fixes (final polish, review and attacker findings):
//   - Website → Projects on the website lists what the public site shows: live projects
//     only (D8), and example projects while "Show example projects on the website" is on
//     (D7, R56). A draft's or a deleted project's switch is not a 500;
//   - a flyer photo comes only from an approved entry of a live, real project (D7, D8);
//   - concurrent Share kit and key-figure saves both land (no lost update);
//   - an area's figure can't be an indicator that belongs to another area (R32).
//
// Set-up: one app and database for the file, with example data off as on production.
// One admin signs in through the real /login and /mfa (createUser + signIn) and does
// every save; projects, entries, photos and metrics are written straight to the
// tables so each case (live, example, draft, deleted) is exact. Flyers are real PNGs
// made with pngjs.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { PNG } from 'pngjs';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { db, agent } = await createTestApp();
const { clearSettingsCache } = await import('../../src/services/settings.js');
const cms = await import('../../src/services/cms.js');

const html = (res) => parse(res.text, { comment: false });

async function setSetting(key, value) {
  await db('settings').insert({ key, value: JSON.stringify(value) }).onConflict('key').merge();
  clearSettingsCache();
}

function png(width, height) {
  const img = new PNG({ width, height });
  img.data.fill(0x34);
  return PNG.sync.write(img);
}

const ctx = {};

// A project with a published version. isDraft and deleted make the two states that
// must never show on the public site; neither is is_published.
async function makeProject(slug, { isExample = false, isDraft = false, deleted = false } = {}) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: 'water' }).first('id');
  const province = await db('provinces').where({ name: 'Western' }).first('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Latefix ${slug}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: `Area of ${slug}`,
      status: 'active',
      start_date: '2026-01-05',
      is_published: !isDraft && !deleted,
      is_example: isExample,
      is_draft: isDraft,
    })
    .returning('id');
  const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: `Summary of ${slug}.` }).returning('id');
  await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  if (deleted) await db('projects').where({ id: p.id }).update({ deleted_at: db.fn.now() });
  return Number(p.id);
}

async function approvedEntry(projectId, { status = 'approved' } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'business_metrics',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: '2026-03-01',
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'approved' ? ctx.reviewer : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    client_app_version: 'test',
  });
  return id;
}

async function fieldPhoto(reportId) {
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 1600,
      height: 1200,
      byte_size: 1000,
      sha256: randomBytes(32).toString('hex'),
      alt_text: 'A water tank beside a garden',
      people_in_photo: 'none',
      report_id: reportId,
      review_status: 'approved',
    })
    .returning('id');
  return m.id;
}

async function makeMetric(key, pillarKey = null) {
  const pillar = pillarKey ? await db('pillars').where({ key: pillarKey }).first('id') : null;
  const [m] = await db('metric_definitions')
    .insert({ key, unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', pillar_id: pillar?.id ?? null, is_public: true, approved_at: db.fn.now() })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: `Label of ${key}`, definition_text: `What ${key} means.`, dedupe_rule_text: `Rule for ${key}.` })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
}

before(async () => {
  await cms.syncRegistry();
  cms.clearCache();
  const users = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
  const admin = await createUser({ roles: ['admin'] });
  ctx.a = agent();
  ({ csrfToken: ctx.csrf } = await signIn(ctx.a, admin));
  // As on production: example data off.
  await setSetting('show_example_data', false);
});

// The admin's list of projects must match what the public site can show, so staff
// never switch on a project that would stay invisible (or be shown by mistake).
describe('Projects on the website lists what the public site shows (D7, D8)', () => {
  before(async () => {
    ctx.live = await makeProject('lf-live');
    ctx.example = await makeProject('lf-example', { isExample: true });
    ctx.draft = await makeProject('lf-draft', { isDraft: true });
    ctx.deleted = await makeProject('lf-deleted', { deleted: true });
  });

  const listed = async () => {
    const doc = html(await ctx.a.get('/admin/website?page=projects').expect(200));
    return new Set(doc.querySelectorAll('input[name$="[present]"]').map((i) => Number(/^rows\[(\d+)\]/.exec(i.getAttribute('name'))[1])));
  };

  test('live projects are listed, drafts and Recently deleted ones are not', async () => {
    await setSetting('show_example_projects', false);
    const ids = await listed();
    assert.ok(ids.has(ctx.live), 'the live project');
    assert.ok(!ids.has(ctx.draft), 'not the draft');
    assert.ok(!ids.has(ctx.deleted), 'not the deleted project');
    assert.ok(!ids.has(ctx.example), 'no example project while the switch is off');
  });

  test('with "Show example projects on the website" on, the example project is listed too', async () => {
    await setSetting('show_example_projects', true);
    const ids = await listed();
    assert.ok(ids.has(ctx.example), 'the example project the public site shows');
    assert.ok(ids.has(ctx.live));
    await setSetting('show_example_projects', false);
  });

  test('a Show on website switch posted for a draft or deleted project is no 500, and nothing is published', async () => {
    for (const id of [ctx.draft, ctx.deleted]) {
      const res = await ctx.a
        .post('/admin/website/projects')
        .type('form')
        .send({ _csrf: ctx.csrf, [`rows[${id}][present]`]: '1', [`rows[${id}][show]`]: '1' });
      assert.ok(res.status < 500, `project ${id}: ${res.status}`);
      const row = await db('projects').where({ id }).first('is_published');
      assert.equal(row.is_published, false);
    }
  });
});

// A flyer is a public picture, so its photo must pass the same rules as any public
// photo: approved, from an approved entry, of a live and real project.
describe('a flyer photo comes from a live, real project’s approved entry (D7, D8)', () => {
  before(async () => {
    ctx.photoProject = await makeProject('lf-photos');
    ctx.okPhoto = await fieldPhoto(await approvedEntry(ctx.photoProject));
    ctx.pendingPhoto = await fieldPhoto(await approvedEntry(ctx.photoProject, { status: 'pending_review' }));
    ctx.goneProject = await makeProject('lf-photos-gone');
    ctx.gonePhoto = await fieldPhoto(await approvedEntry(ctx.goneProject));
    ctx.draftProject = await makeProject('lf-photos-draft');
    ctx.draftPhoto = await fieldPhoto(await approvedEntry(ctx.draftProject));
    // Both went live first, then one was deleted and the other made a draft again.
    await db('projects').where({ id: ctx.goneProject }).update({ is_published: false });
    await db('projects').where({ id: ctx.goneProject }).update({ deleted_at: db.fn.now() });
    await db('projects').where({ id: ctx.draftProject }).update({ is_published: false });
    await db('projects').where({ id: ctx.draftProject }).update({ is_draft: true });
  });

  test('only the live project’s approved photo is offered', async () => {
    const doc = html(await ctx.a.get('/admin/website?page=share-kit').expect(200));
    const offered = doc.querySelectorAll('input[name="flyer-photo"]').map((i) => i.getAttribute('value'));
    assert.ok(offered.includes(ctx.okPhoto), 'the live project’s photo');
    assert.ok(!offered.includes(ctx.gonePhoto), 'not a deleted project’s photo');
    assert.ok(!offered.includes(ctx.draftPhoto), 'not a draft’s photo');
    assert.ok(!offered.includes(ctx.pendingPhoto), 'not an unapproved entry’s photo');
  });

  test('saving a flyer with a deleted or draft project’s photo is refused (422 photo_not_allowed)', async () => {
    for (const photoId of [ctx.gonePhoto, ctx.draftPhoto, ctx.pendingPhoto]) {
      const res = await ctx.a
        .post('/admin/website/share-kit/flyers')
        .set('X-CSRF-Token', ctx.csrf)
        .set('Accept', 'application/json')
        .field('size', 'square')
        .field('photoId', photoId)
        .attach('file', png(1080, 1080), 'f.png')
        .expect(422);
      assert.equal(res.body.error.code, 'photo_not_allowed');
    }
    await ctx.a
      .post('/admin/website/share-kit/flyers')
      .set('X-CSRF-Token', ctx.csrf)
      .set('Accept', 'application/json')
      .field('size', 'square')
      .field('photoId', ctx.okPhoto)
      .attach('file', png(1080, 1080), 'f.png')
      .expect(201);
  });
});

// The Share kit and the key figures each live in one JSON settings row. Saves that
// run at the same time must each keep the others' changes (the row is read and
// written in one transaction under an advisory lock), so no save is silently lost.
describe('concurrent saves keep every change (no lost update)', () => {
  test('three flyers saved at once all end up in the Share kit', async () => {
    for (let round = 0; round < 3; round += 1) {
      const saves = await Promise.all(
        [
          ['square', 1080, 1080],
          ['tall', 1080, 1920],
          ['link', 1200, 630],
        ].map(([size, w, h]) =>
          ctx.a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', ctx.csrf).set('Accept', 'application/json').field('size', size).attach('file', png(w, h), `${size}.png`).expect(201),
        ),
      );
      clearSettingsCache();
      const kit = (await db('settings').where({ key: 'share_kit' }).first('value')).value;
      for (const res of saves) {
        const { size, mediaId } = res.body.flyer;
        assert.equal(kit.flyers[size]?.mediaId, mediaId, `round ${round}: the ${size} flyer`);
      }
    }
  });

  test('a flyer saved while the link and buttons are saved is kept', async () => {
    const [flyer] = await Promise.all([
      ctx.a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', ctx.csrf).set('Accept', 'application/json').field('size', 'link').attach('file', png(1200, 630), 'link.png').expect(201),
      ctx.a.post('/admin/website/share-kit').set('X-CSRF-Token', ctx.csrf).set('Accept', 'application/json').send({ link: '/about', button_facebook: '1', button_whatsapp: '1', button_copy: '1' }),
    ]);
    clearSettingsCache();
    const kit = (await db('settings').where({ key: 'share_kit' }).first('value')).value;
    assert.equal(kit.flyers.link?.mediaId, flyer.body.flyer.mediaId);
    assert.equal(kit.link, '/about');
  });

  test('two figures changed at once both persist', async () => {
    await makeMetric('lf_wells');
    await makeMetric('lf_gardens');
    for (let round = 0; round < 3; round += 1) {
      const [x, y] = round % 2 ? ['lf_gardens', 'lf_wells'] : ['lf_wells', 'lf_gardens'];
      await Promise.all([
        ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'water', metric: x, pillar: '' }).expect(200),
        ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'jobs', metric: y, pillar: '' }).expect(200),
      ]);
      clearSettingsCache();
      const slots = (await db('settings').where({ key: 'key_figures' }).first('value')).value;
      assert.equal(slots.find((s) => s.id === 'water').metric, x, `round ${round}: water`);
      assert.equal(slots.find((s) => s.id === 'jobs').metric, y, `round ${round}: jobs`);
    }
  });
});

// A figure shown for one area (pillar) may count only an indicator of that area or
// one about all SRCA's work, so an area page never shows another area's number.
describe('an area’s figure counts an indicator of that area or of all SRCA’s work (R32)', () => {
  test('an indicator that belongs to another area is refused (422), its own area and all areas are fine', async () => {
    await makeMetric('lf_classrooms', 'education');
    const refused = await ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'jobs', metric: 'lf_classrooms', pillar: 'jobs' }).expect(422);
    assert.equal(refused.body.error.code, 'indicator_not_in_area');
    assert.match(refused.body.error.message, /Education/);
    await ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'jobs', metric: 'lf_classrooms', pillar: 'education' }).expect(200);
    await ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'jobs', metric: 'lf_classrooms', pillar: '' }).expect(200);
    // An indicator about all of SRCA's work can be counted over any area.
    await ctx.a.post('/admin/website/key-figures').set('X-CSRF-Token', ctx.csrf).send({ slot: 'jobs', metric: 'lf_wells', pillar: 'jobs' }).expect(200);
  });
});
