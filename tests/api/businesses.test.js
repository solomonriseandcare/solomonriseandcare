// Business profiles (§5.2, §9.6, §8.5) through the admin's real pages, on the demo seed
// so its phase 3 example data is checked too: figures come only from approved entries
// and can't be edited, the profile's text round-trips through versions (save draft,
// publish, see earlier versions, restore), the photo must be publicly usable, stage and
// start date save directly, and who may do what.

// What a business profile is: some projects are small businesses (a bakery, a coconut
// oil co-op). Their public page shows text staff write (name, what it does, a photo:
// versioned like other public text) and figures (employees, progress toward
// self-sustaining) that come only from approved field entries through the view
// v_business_figures, so a figure on the website is always backed by a visit.
//
// Set-up: one database with seed-demo.sql, whose example bakery and co-op are used
// throughout. `editor` is an admin since R23 (the name is older). Forms are posted
// with the CSRF header, as the admin pages do.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { signedInCookie } = await import('../helpers/auth.js');
const { setSetting } = await import('../../src/services/settings.js');
const businesses = await import('../../src/services/businesses.js');

const people = {};
let bakery; // { projectId, profileId }
let coop;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

async function profileOf(slug) {
  const row = await db('business_profiles as b').join('projects as p', 'p.id', 'b.project_id').where('p.slug', slug).first('b.id', 'b.project_id');
  return { profileId: row.id, projectId: row.project_id };
}

// The published text version, and the figures the view computes from approved entries.
const liveVersion = (profileId) =>
  db('business_profile_versions as v').join('business_profiles as b', 'b.published_version_id', 'v.id').where('b.id', profileId).first('v.*');
const figures = (profileId) => db('v_business_figures').where({ business_profile_id: profileId }).first();

before(async () => {
  people.admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  bakery = await profileOf('bakery-training-kitchen');
  coop = await profileOf('virgin-coconut-oil-co-op');
});

// The demo seed is what judges and testers see, so its own rules are checked: every row
// is marked example (so hiding examples hides it all), its pictures carry no metadata
// or people, and it leaves due check-ins for the offline end-to-end test to use.
describe('the phase 3 demo data', () => {
  test('business figures, headline results and progress come from approved example entries', async () => {
    const b = await figures(bakery.profileId);
    assert.equal(Number(b.employees), 4);
    assert.equal(Number(b.self_sustaining_progress), 10);
    assert.ok(b.employees_as_of && b.employees_report_id);
    const c = await figures(coop.profileId);
    assert.equal(Number(c.employees), 8);
    assert.equal(Number(c.self_sustaining_progress), 30);

    const results = await db('v_public_results').where({ key: 'example_people_reached' }).first();
    assert.equal(Number(results.value), 224);
    assert.equal(results.source_report_count, 5);
    assert.equal(results.is_example, true);
    assert.ok(results.as_of_date);

    const progress = await db('v_project_progress as g').join('projects as p', 'p.id', 'g.project_id').select('p.slug', 'g.progress_pct', 'g.approved_report_count');
    const bySlug = Object.fromEntries(progress.map((r) => [r.slug, r]));
    assert.equal(bySlug['rainwater-tanks-for-village-schools'].progress_pct, 100);
    assert.equal(bySlug['virgin-coconut-oil-co-op'].progress_pct, 25);
    assert.ok(progress.every((r) => r.approved_report_count >= 2), 'every example project has several approved entries (§7.14)');
  });

  test('everything it adds is example data, and pictures are clean, usable and have no people', async () => {
    // db/seed.sql (not the demo seed) puts the brand kit's logo SVGs in the library as
    // real, non-example website images (§6.5). Uploads refuse SVG, so the SVG type
    // marks exactly those rows; everything else here is the demo seed's.
    const notLogo = (q, col = 'mime_type') => q.whereNot(col, 'image/svg+xml');
    for (const table of ['field_reports', 'consent_records', 'media', 'stories', 'business_profiles']) {
      const q = db(table).where({ is_example: false });
      if (table === 'media') notLogo(q);
      const notExample = await q.count({ n: '*' }).first();
      assert.equal(notExample.n, 0, `${table}: every demo row is example data`);
    }
    const media = await notLogo(db('media')).select('id', 'people_in_photo', 'review_status', 'alt_text', 'report_id');
    assert.equal(media.length, 18);
    assert.ok(media.every((m) => m.people_in_photo === 'none' && /^Example illustration/.test(m.alt_text) && m.report_id));
    const usable = await notLogo(db('v_media_public_usable as u').join('media as m', 'm.id', 'u.media_id'), 'm.mime_type').pluck('u.media_id');
    assert.equal(usable.length, 17, 'all but the waiting entry’s picture (phase 3’s eight and phase 10’s ten, R39)');

    const { inspectJpeg } = await import('../../src/services/media.js');
    const blobs = await notLogo(db('media_blobs as b').join('media as m', 'm.id', 'b.media_id'), 'm.mime_type').select('b.data', 'b.thumb');
    for (const b of blobs) {
      for (const buf of [b.data, b.thumb]) assert.deepEqual(inspectJpeg(buf)?.metadata, [], 'no EXIF, XMP, IPTC or trailing bytes');
    }

    const child = await db('consent_records').where({ subject_kind: 'child' }).first();
    assert.equal(child.relationship, 'parent_or_guardian');
    assert.equal(child.allows_name, false);
  });

  test('leaves ten due or overdue check-ins for the offline end-to-end test', async () => {
    // tests/e2e/offline.spec.js posts ten entries, each ticking a due or overdue
    // check-in on the example projects; approved demo entries must not use them up.
    const { n } = await db('v_checkins').whereIn('state', ['due', 'overdue']).whereNot('entry_type', 'story').count({ n: '*' }).first();
    assert.ok(n >= 10, `${n} due or overdue check-ins`);
  });
});

// There is no form field for a figure, a posted one is ignored, and the services refuse
// it outright (a Zod error). Only a newly approved entry moves a figure.
describe('figures are not editable', () => {
  test('the page shows them read-only, with where each comes from', async () => {
    const res = await page(people.editor, `/admin/projects/${bakery.projectId}/business`).expect(200);
    assert.match(res.text, /People employed/);
    assert.match(res.text, /<strong>4<\/strong>/);
    assert.match(res.text, /<strong>10%<\/strong>/);
    assert.match(res.text, /Where does this number come from\?/);
    assert.doesNotMatch(res.text, /name="(employees|selfSustainingProgress|self_sustaining_progress)"/);
  });

  test('posting figures changes nothing, and the services refuse them outright', async () => {
    const before = await figures(bakery.profileId);
    const live = await liveVersion(bakery.profileId);
    await form(people.editor, `/admin/projects/${bakery.projectId}/business`, {
      name: live.name,
      whatItDoes: live.what_it_does,
      photoMediaId: live.photo_media_id,
      employees: '999',
      selfSustainingProgress: '100',
      action: 'publish',
    }).expect(303);
    await form(people.editor, `/admin/projects/${bakery.projectId}/business/details`, { stage: 'training', startedOn: '2026-08-12', employees: '999' }).expect(303);
    assert.deepEqual(await figures(bakery.profileId), before);

    await assert.rejects(businesses.saveBusinessText(bakery.profileId, { name: 'X', employees: 5 }), { name: 'ZodError' });
    await assert.rejects(businesses.updateBusinessDetails(bakery.profileId, { stage: 'operating', startedOn: '2026-01-01', selfSustainingProgress: 90 }), { name: 'ZodError' });
  });

  test('a newly approved business entry is what moves them', async () => {
    const field = await db('users').where({ email: 'field.demo@example.org' }).first('id');
    const editor = await db('users').where({ email: 'editor.demo@example.org' }).first('id');
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId,
      project_id: coop.projectId,
      entry_type: 'business_metrics',
      submitted_by: field.id,
      device_created_at: new Date(),
      visit_date: await db.raw('select srca_today() as d').then((r) => r.rows[0].d),
      gps_status: 'unavailable',
      status: 'approved',
      reviewed_by: editor.id,
      reviewed_at: new Date(),
      client_app_version: 'test',
      is_example: true,
    });
    const metric = (key) => db('metric_definitions').where({ key }).first('id').then((m) => m.id);
    await db('field_metric_values').insert([
      { report_id: reportId, metric_definition_id: await metric('employees'), value: 11 },
      { report_id: reportId, metric_definition_id: await metric('self_sustaining_progress'), value: 42.5 },
    ]);
    const f = await businesses.businessFigures(coop.profileId);
    assert.equal(f.employees, 11);
    assert.equal(f.selfSustainingProgress, 42.5);
    assert.equal(f.employeesReportId, reportId);
  });
});

// Save draft, publish, earlier versions, restore and discard, as for every public text.
// The photo must be publicly usable when chosen and again when published, because its
// consent or review state may change in between.
describe('profile versions round trip', () => {
  test('save draft keeps the website as it was; publish, see earlier versions, restore', async () => {
    const original = await liveVersion(coop.profileId);
    const base = `/admin/projects/${coop.projectId}/business`;

    await form(people.editor, base, { name: 'Coconut oil co-op (renamed)', whatItDoes: 'New words.', photoMediaId: original.photo_media_id, changeNote: 'Renamed', action: 'save' }).expect(303);
    let row = await db('business_profiles').where({ id: coop.profileId }).first();
    assert.notEqual(row.draft_version_id, row.published_version_id);
    assert.equal((await liveVersion(coop.profileId)).name, original.name, 'the website keeps the published name');

    await form(people.editor, base, { name: 'Coconut oil co-op (renamed)', whatItDoes: 'New words.', photoMediaId: original.photo_media_id, action: 'publish' }).expect(303);
    const live = await liveVersion(coop.profileId);
    assert.equal(live.name, 'Coconut oil co-op (renamed)');
    assert.equal(live.change_note, 'Renamed');
    row = await db('business_profiles').where({ id: coop.profileId }).first();
    assert.equal(row.published_by, people.editor.id);
    assert.equal(row.is_published, true);
    const published = await db('audit_log').where({ action: 'business.publish', entity_id: String(coop.profileId) }).orderBy('id', 'desc').first();
    assert.equal(published.before.name, original.name);
    assert.equal(published.after.name, 'Coconut oil co-op (renamed)');

    const view = await page(people.editor, base).expect(200);
    assert.match(view.text, /See earlier versions/);
    assert.match(view.text, /Example: added a photo/, 'the seeded history is listed');

    await form(people.editor, `${base}/restore/${original.id}`).expect(303);
    row = await db('business_profiles').where({ id: coop.profileId }).first();
    const draft = await db('business_profile_versions').where({ id: row.draft_version_id }).first();
    assert.equal(draft.name, original.name);
    assert.equal(draft.photo_media_id, original.photo_media_id);
    assert.equal((await liveVersion(coop.profileId)).name, 'Coconut oil co-op (renamed)', 'restoring makes a draft; the website changes on publish');
    assert.ok(await db('audit_log').where({ action: 'business.restore', entity_id: String(coop.profileId) }).first());

    await form(people.editor, base, { name: draft.name, whatItDoes: draft.what_it_does, photoMediaId: draft.photo_media_id, action: 'publish' }).expect(303);
    assert.equal((await liveVersion(coop.profileId)).name, original.name);

    // Another profile's version can't be restored into this one.
    const foreign = await db('business_profile_versions').where({ business_profile_id: bakery.profileId }).first('id');
    await form(people.editor, `${base}/restore/${foreign.id}`).expect(404);
  });

  test('discard draft goes back to the live version', async () => {
    const base = `/admin/projects/${bakery.projectId}/business`;
    const live = await liveVersion(bakery.profileId);
    await form(people.editor, base, { name: 'Draft name', whatItDoes: live.what_it_does, photoMediaId: live.photo_media_id, action: 'save' }).expect(303);
    await form(people.editor, `${base}/discard`).expect(303);
    const row = await db('business_profiles').where({ id: bakery.profileId }).first();
    assert.equal(row.draft_version_id, row.published_version_id);
  });

  test('only a publicly usable photo can be chosen or published', async () => {
    const base = `/admin/projects/${bakery.projectId}/business`;
    const live = await liveVersion(bakery.profileId);
    const waiting = await db('media').where({ review_status: 'pending' }).first('id');
    const res = await form(people.editor, base, { name: live.name, whatItDoes: live.what_it_does, photoMediaId: waiting.id, action: 'save' });
    assert.equal(res.status, 422);
    assert.match(res.text, /can’t be used publicly/);

    const usable = await db('v_media_public_usable').whereNot('media_id', live.photo_media_id).first('media_id');
    await form(people.editor, base, { name: live.name, whatItDoes: live.what_it_does, photoMediaId: usable.media_id, action: 'publish' }).expect(303);
    assert.equal((await liveVersion(bakery.profileId)).photo_media_id, usable.media_id);

    // The chosen photo loses its usability (here: hidden from the public) before publish.
    await form(people.editor, base, { name: `${live.name}.`, whatItDoes: live.what_it_does, photoMediaId: usable.media_id, action: 'save' }).expect(303);
    await db('media').where({ id: usable.media_id }).update({ keep_internal: true });
    try {
      const refused = await form(people.editor, base, { name: `${live.name}.`, whatItDoes: live.what_it_does, photoMediaId: usable.media_id, action: 'publish' });
      assert.equal(refused.status, 422);
      assert.match(refused.text, /can’t be used publicly/);
    } finally {
      await db('media').where({ id: usable.media_id }).update({ keep_internal: false });
    }
    await form(people.editor, base, { name: live.name, whatItDoes: live.what_it_does, photoMediaId: live.photo_media_id, action: 'publish' }).expect(303);
  });
});

// Stage and start date are plain facts, saved at once and audited. Taking a profile off
// the website has its own confirmation page (works without JavaScript); the retired
// approval setting must not bring back an approval step.
describe('stage, start date and publishing', () => {
  test('stage and start date save at once and are audited; bad values are refused', async () => {
    const base = `/admin/projects/${bakery.projectId}/business`;
    await form(people.editor, `${base}/details`, { stage: 'operating', startedOn: '2026-08-15' }).expect(303);
    const row = await db('business_profiles').where({ id: bakery.profileId }).first();
    assert.equal(row.stage, 'operating');
    assert.equal(row.started_on, '2026-08-15');
    const entry = await db('audit_log').where({ action: 'business.update', entity_id: String(bakery.profileId) }).orderBy('id', 'desc').first();
    assert.equal(entry.after.stage, 'operating');

    const bad = await form(people.editor, `${base}/details`, { stage: 'famous', startedOn: '2026-02-30' });
    assert.equal(bad.status, 422);
    assert.match(bad.text, /Choose the stage/);
    assert.match(bad.text, /That date does not exist/);
    await form(people.editor, `${base}/details`, { stage: 'training', startedOn: '2026-08-12' }).expect(303);
  });

  test('take off the website and publish again; the retired approval setting is not read (LC-4)', async () => {
    const base = `/admin/projects/${coop.projectId}/business`;
    const liveView = await page(people.editor, base).expect(200);
    assert.match(liveView.text, /href="[^"]+\/business\/unpublish">Take off the website<\/a>/);
    // The question is its own page, so it is asked without JavaScript too.
    const ask = await page(people.editor, `${base}/unpublish`).expect(200);
    assert.match(ask.text, /Take this business off the website\?/);
    assert.match(ask.text, /data-page-header/);
    assert.equal((await db('business_profiles').where({ id: coop.profileId }).first()).is_published, true, 'opening the question changes nothing');
    await form(people.editor, `${base}/unpublish`).expect(303);
    assert.equal((await db('business_profiles').where({ id: coop.profileId }).first()).is_published, false);
    assert.ok(await db('audit_log').where({ action: 'business.unpublish', entity_id: String(coop.profileId) }).first());
    assert.match((await page(people.editor, base).expect(200)).text, /Taken off the website\./);
    // Not live: nothing to take off.
    await page(people.editor, `${base}/unpublish`).expect(303);

    await setSetting('require_publish_approval', true, { id: people.admin.id });
    try {
      const live = await liveVersion(coop.profileId);
      const editorView = await page(people.editor, base).expect(200);
      assert.doesNotMatch(editorView.text, /Send for approval|approval request|Approve and publish/);
      // An old approval request left on the row is cleared by publishing.
      await db('business_profiles').where({ id: coop.profileId }).update({ approval_requested_by: people.editor.id, approval_requested_at: db.fn.now() });
      await form(people.editor, base, { name: live.name, whatItDoes: live.what_it_does, photoMediaId: live.photo_media_id, action: 'publish' }).expect(303);
      const row = await db('business_profiles').where({ id: coop.profileId }).first();
      assert.equal(row.is_published, true, 'an editor publishes directly');
      assert.equal(row.approval_requested_at, null);
      assert.equal(await db('audit_log').where({ action: 'business.request_approval', entity_id: String(coop.profileId) }).first(), undefined);
    } finally {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
    }
  });

  test('the page draws the shared header: back to the project’s Website section, no old section links (F-09)', async () => {
    const view = await page(people.editor, `/admin/projects/${bakery.projectId}/business`).expect(200);
    assert.match(view.text, /<header class="page-header" data-page-header>/);
    assert.match(view.text, new RegExp(`class="page-header__back" href="/admin/projects/${bakery.projectId}#website"`));
    assert.doesNotMatch(view.text, /Sections of this project|← All projects/);
    assert.equal((view.text.match(/Help with this screen/g) ?? []).length, 1, 'one Help link, on the title row');
  });

  test('viewers read the profile and can’t change it; a project that isn’t a business has none', async () => {
    const base = `/admin/projects/${bakery.projectId}/business`;
    const view = await page(people.viewer, base).expect(200);
    assert.doesNotMatch(view.text, /name="name"/);
    assert.match(view.text, /People employed/);
    await form(people.viewer, base, { name: 'x', action: 'save' }).expect(403);
    await form(people.viewer, `${base}/details`, { stage: 'operating', startedOn: '2026-01-01' }).expect(403);
    await form(people.viewer, `${base}/unpublish`).expect(403);
    await page(people.viewer, `${base}/unpublish`).expect(403);
    await form(people.admin, `${base}/send-back`, { note: 'x' }).expect(404);

    const school = await db('projects').where({ slug: 'books-by-canoe' }).first('id');
    const none = await page(people.editor, `/admin/projects/${school.id}/business`);
    assert.equal(none.status, 404);
    assert.match(none.text, /not a business/);
    await form(people.editor, `/admin/projects/${school.id}/business`, { name: 'x', action: 'save' }).expect(404);
  });
});
