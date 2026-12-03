// Final polish R17-R19, the review's findings on the projects lane (NOTES/review): a
// project in Recently deleted is closed everywhere under its address (business profile,
// stories, entries: 404 for everyone but admins, every change refused), so nobody can
// turn "Kept for the record" into a purge by withdrawing its approved entries; the
// purge job reads every batch, not only the first; every Delete but a draft's asks for
// a fresh sign-in code, so a stale session cannot delete projects one at a time or
// after hiding them; a forged `saveAs=draft` on a live project gets the full rules;
// Delete for good keeps no exact GPS of the entries' photos; "Deleted for good on"
// names the purge job's run.

// Why these matter: a project with approved entries is "Kept for the record" and is
// never purged. If its entries, stories or business could still be changed while it
// sits in Recently deleted, someone could withdraw the approved entries and let the
// purge job erase the record. So every write under a deleted project is refused (409
// "Restore it first" for admins, 403 or 404 for everyone else), in the routes and in
// the services, whichever screen calls them.
//
// Set-up: one database with seed-demo.sql (the seeded "Bakery training kitchen" has a
// story, approved entries and a business profile). Sessions come from
// signedInCookie(); staleCode() ages a session's sign-in code.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { signedInCookie } = await import('../helpers/auth.js');
const projects = await import('../../src/services/projects.js');
const reports = await import('../../src/services/reports.js');
const stories = await import('../../src/services/stories.js');
const businesses = await import('../../src/services/businesses.js');
const { staffToday } = await import('../../src/services/checkins.js');

const people = {};
let refs;
let today;
let seq = 0;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
/** A Website editor's answer after R23: 403, or 404 where the deleted project is checked first. */
// Passed to supertest's expect(): accepts 403 or 404, the two ways a Website editor is
// turned away depending on which check runs first.
const refused = (res) => {
  if (![403, 404].includes(res.status)) throw new Error(`expected 403 or 404, got ${res.status}`);
};
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const toastOf = async (who, url) => /class="toast__text">([^<]*)</.exec((await page(who, url).expect(200)).text)?.[1] ?? '';
const daysAgo = (n) => new Date(Date.now() - n * 86400e3);

/** Age this person's sign-in code past the 15 minutes (DECISIONS §97). */
async function staleCode(who) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [
    Date.now() - 16 * 60 * 1000,
    String(who.id),
  ]);
}

async function makeProject({ published = false, draft = false } = {}) {
  seq += 1;
  const [p] = await db('projects')
    .insert({
      slug: `delrev-${process.pid}-${seq}`,
      name: `Review test ${process.pid}-${seq}`,
      project_type_id: refs.type.id,
      focus_area_id: refs.type.default_focus_area_id,
      province_id: refs.province.id,
      area_label: 'Auki area, Malaita',
      status: 'active',
      start_date: '2026-06-01',
      is_published: published,
      is_draft: draft,
    })
    .returning('*');
  return p;
}

async function approvedEntry(projectId) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: people.field.id,
    device_created_at: new Date(),
    visit_date: '2026-11-01',
    gps_status: 'skipped',
    status: 'approved',
    reviewed_by: people.admin.id,
    reviewed_at: new Date(),
    client_app_version: 'test',
  });
  return id;
}

before(async () => {
  people.admin = await session(['admin']);
  people.admin2 = await session(['admin']);
  // R23 (team lane): the Website editor no longer opens Projects at all (403 before any
  // project rule); a viewer stands for the non-admins who get 404 here.
  people.editor = await session(['editor']);
  people.projectAdmin = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  today = await staffToday();
  refs = {
    type: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// The seed bakery is deleted once in before(); each test then probes its pages and
// every write path under it.
describe('a deleted project is closed under its whole address (R18, D8)', () => {
  let bakery;
  let story;
  let entryIds;
  let profile;

  before(async () => {
    bakery = await db('projects').where({ slug: 'bakery-training-kitchen' }).first();
    story = await db('stories').where({ project_id: bakery.id }).first();
    entryIds = await db('field_reports').where({ project_id: bakery.id, status: 'approved' }).orderBy('id').pluck('id');
    profile = await db('business_profiles').where({ project_id: bakery.id }).first();
    assert.ok(story && entryIds.length && profile, 'the seed bakery has a story, approved entries and a business profile');
    await projects.deleteProject(bakery.id, { user: people.admin.user });
  });

  test('editors and viewers get 404 on its business, story and entry pages, and do not see its stories on the Stories tab', async () => {
    for (const who of [people.editor, people.viewer]) {
      if (who === people.editor) {
        // R23: a Website editor is refused (403, or 404 where the deleted project is
        // checked first); never a page.
        for (const url of [`/admin/projects/${bakery.id}/business`, `/admin/projects/${bakery.id}/stories/${story.id}`, `/admin/entries/${entryIds[0]}`, `/admin/projects/stories?project=${bakery.id}`]) {
          await page(who, url).expect(refused);
        }
        continue;
      }
      await page(who, `/admin/projects/${bakery.id}/business`).expect(404);
      await page(who, `/admin/projects/${bakery.id}/stories/${story.id}`).expect(404);
      await page(who, `/admin/entries/${entryIds[0]}`).expect(404);
      const tab = (await page(who, `/admin/projects/stories?project=${bakery.id}`).expect(200)).text;
      assert.ok(!tab.includes(story.id), 'its stories are not listed for them');
    }
    // Admins see it, read-only.
    const entry = (await page(people.admin, `/admin/entries/${entryIds[0]}`).expect(200)).text;
    assert.match(entry, /Restore the project to review or change its entries\./);
    assert.ok(!entry.includes(`/admin/entries/${entryIds[0]}/withdraw`), 'no Withdraw link');
    const business = (await page(people.admin, `/admin/projects/${bakery.id}/business`).expect(200)).text;
    assert.ok(!business.includes(`action="/admin/projects/${bakery.id}/business/details"`), 'no business form');
    const storyPage = (await page(people.admin, `/admin/projects/${bakery.id}/stories/${story.id}`).expect(200)).text;
    assert.ok(!storyPage.includes(`action="/admin/projects/${bakery.id}/stories/${story.id}/unpublish"`), 'no unpublish form');
  });

  test('every change is refused and nothing changes: business, stories, entries (withdraw keeps it "Kept for the record")', async () => {
    const profileBefore = await db('business_profiles').where({ id: profile.id }).first();
    const storyBefore = await db('stories').where({ id: story.id }).first();
    // Editors: 404 (they do not see it); admins: 409, "Restore it first".
    for (const [who, status] of [
      [people.editor, refused],
      [people.admin, 409],
    ]) {
      await form(who, `/admin/projects/${bakery.id}/business/details`, { stage: 'growing', startedOn: '2026-01-01' }).expect(status);
      await form(who, `/admin/projects/${bakery.id}/business`, { name: 'Changed', whatItDoes: 'Changed', action: 'publish' }).expect(status);
      await form(who, `/admin/projects/${bakery.id}/business/unpublish`, {}).expect(status);
      await form(who, `/admin/projects/${bakery.id}/stories/${story.id}`, { title: 'Changed', body: 'Changed', action: 'publish' }).expect(status);
      await form(who, `/admin/projects/${bakery.id}/stories/${story.id}/unpublish`, {}).expect(status);
      await form(who, `/admin/projects/${bakery.id}/stories`, { consentRecordId: randomUUID(), title: 'New', body: 'New' }).expect(status);
    }
    // The pages that only lead to a change are refused too.
    await page(people.admin, `/admin/projects/${bakery.id}/stories/new`).expect(409);
    await page(people.admin, `/admin/projects/${bakery.id}/business/unpublish`).expect(409);
    await page(people.editor, `/admin/projects/${bakery.id}/stories/new`).expect(refused);
    await form(people.admin, `/admin/projects/stories/${story.id}/website`, { on: '0', back: '/admin/projects/stories' }).expect(303);
    for (const id of entryIds) {
      await form(people.editor, `/admin/entries/${id}/withdraw`, { reason: 'Gone', expectedVersion: '1' }).expect(refused);
      const res = await form(people.admin, `/admin/entries/${id}/withdraw`, { reason: 'Gone', expectedVersion: '1' }).expect(303);
      assert.equal(res.headers.location, `/admin/entries/${id}`);
      await assert.rejects(reports.withdrawEntry(id, { reason: 'Gone' }, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
      const { version } = await db('field_reports').where({ id }).first('version');
      await assert.rejects(reports.staffEdit(id, { expectedVersion: version, visitDate: '2026-11-02', note: 'x', metrics: {} }, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    }
    await assert.rejects(stories.saveStoryText(story.id, { title: 'x', body: 'y' }, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    await assert.rejects(stories.setStoryOnWebsite(story.id, false, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    await assert.rejects(projects.assignFieldStaff(bakery.id, people.field.id, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    // The business services refuse it too, whoever calls them (Data → Tables writes the
    // stage and start date through updateBusinessDetails; projects-requests 16).
    await assert.rejects(businesses.updateBusinessDetails(profile.id, { stage: 'operating', startedOn: '2026-01-01' }, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    await assert.rejects(businesses.unpublishBusinessProfile(profile.id, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
    // Data → Tables' writer (updateProject): a rename of a deleted project is refused.
    const row = await db('projects').where({ id: bakery.id }).first();
    await assert.rejects(
      projects.updateProject(
        bakery.id,
        {
          name: 'Renamed while deleted',
          projectTypeId: row.project_type_id,
          focusAreaId: row.focus_area_id,
          provinceId: row.province_id,
          areaLabel: row.area_label,
          publicLat: row.public_lat == null ? null : Number(row.public_lat),
          publicLon: row.public_lon == null ? null : Number(row.public_lon),
          status: row.status,
          startDate: row.start_date,
          endDate: row.end_date,
          isPublished: false,
          isExample: row.is_example,
        },
        { user: people.admin.user },
      ),
      { status: 409, code: 'project_deleted' },
    );

    assert.equal(await db('field_reports').where({ project_id: bakery.id, status: 'approved' }).count({ n: '*' }).first().then((r) => Number(r.n)), entryIds.length);
    const profileAfter = await db('business_profiles').where({ id: profile.id }).first();
    assert.deepEqual([profileAfter.stage, profileAfter.is_published, String(profileAfter.updated_at)], [profileBefore.stage, profileBefore.is_published, String(profileBefore.updated_at)]);
    const storyAfter = await db('stories').where({ id: story.id }).first();
    assert.deepEqual([storyAfter.status, String(storyAfter.updated_at)], [storyBefore.status, String(storyBefore.updated_at)]);
    assert.equal((await db('projects').where({ id: bakery.id }).first()).name, row.name);
    const listed = (await projects.listDeleted()).find((r) => r.id === Number(bakery.id));
    assert.equal(listed.keptForRecord, true, 'still kept for the record');
    // So the purge job, a month on, leaves it alone.
    await db('projects').where({ id: bakery.id }).update({ deleted_at: daysAgo(40) });
    await projects.purgeDeletedProjects({ now: new Date() });
    assert.ok(await db('projects').where({ id: bakery.id }).first(), 'not deleted for good');
  });

  test('the deleted project’s own page draws its sections without review actions', async () => {
    const shown = (await page(people.admin, `/admin/projects/${bakery.id}`).expect(200)).text;
    assert.match(shown, /Restore the project to review its entries\./);
    assert.ok(!shown.includes('+ Add a story'));
  });
});

// The purge job pages through candidates in batches; projects it must keep may not stop
// it reaching later ones. When a project is purged its photos lose their exact GPS too.
describe('the purge job reads every batch (R18)', () => {
  test('projects kept for the record with lower ids do not hold back a later deleted project', async () => {
    const kept = [];
    for (let i = 0; i < 3; i += 1) {
      const p = await makeProject();
      await approvedEntry(p.id);
      kept.push(p);
    }
    const plain = await makeProject();
    for (const p of [...kept, plain]) await projects.deleteProject(p.id, { user: people.admin.user });
    await db('projects').whereIn('id', [...kept, plain].map((p) => p.id)).update({ deleted_at: daysAgo(40) });
    const out = await projects.purgeDeletedProjects({ now: new Date(), batch: 2 });
    assert.equal(await db('projects').where({ id: plain.id }).first(), undefined, 'the plain one is deleted for good in the same run');
    assert.ok(out.kept >= 3 && out.purged >= 1);
    assert.equal(await db('projects').whereIn('id', kept.map((p) => p.id)).count({ n: '*' }).first().then((r) => Number(r.n)), 3, 'the kept ones stay');
  });

  test('"Deleted for good on" is the purge job’s first run after the 30 days', () => {
    assert.equal(projects.purgeDateFor(new Date('2026-11-01T05:00:00Z')).toISOString(), '2026-12-02T03:30:00.000Z');
    assert.equal(projects.purgeDateFor(new Date('2026-11-01T02:00:00Z')).toISOString(), '2026-12-01T03:30:00.000Z');
    assert.equal(projects.purgeDateFor(new Date('2026-11-01T03:30:00Z')).toISOString(), '2026-12-02T03:30:00.000Z');
  });

  test('Delete for good keeps no exact GPS of the entries’ photos', async () => {
    const p = await makeProject();
    const reportId = randomUUID();
    await db('field_reports').insert({ id: reportId, project_id: p.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: '2026-11-01', gps_status: 'skipped', status: 'rejected', client_app_version: 'test' });
    const [photo] = await db('media')
      .insert({ kind: 'field_photo', mime_type: 'image/jpeg', byte_size: 10, sha256: 'b'.repeat(64), report_id: reportId, gps_lat: -9.431234, gps_lon: 159.955678 })
      .returning('id');
    await projects.deleteProject(p.id, { user: people.admin.user });
    await projects.purgeProject(p.id, { user: people.admin.user });
    const m = await db('media').where({ id: photo.id }).first();
    assert.ok(m.deleted_at, 'the photo is deleted');
    assert.deepEqual([m.gps_lat, m.gps_lon, m.report_id], [null, null, null]);
  });
});

// No route around the sign-in-code rule: deleting one project at a time, hiding it
// first, or mixing a draft into the selection all still ask for a fresh code.
describe('a fresh sign-in code for every Delete but a draft’s (R17, D1)', () => {
  const deletedCount = (ids) => db('projects').whereIn('id', ids).whereNotNull('deleted_at').count({ n: '*' }).first().then((r) => Number(r.n));

  test('a stale session cannot delete hidden projects one request at a time', async () => {
    const [a, b] = [await makeProject(), await makeProject()];
    await staleCode(people.admin2);
    for (const p of [a, b]) {
      const asked = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(p.id)] }).expect(303);
      assert.match(asked.headers.location, /^\/admin\/projects\/bulk\/confirm\?action=delete/);
      const posted = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(p.id)], confirmed: '1' }).expect(303);
      assert.match(posted.headers.location, /^\/mfa\?next=/);
      // The single Delete address sends it to the confirmation page as well.
      const single = await form(people.admin2, `/admin/projects/${p.id}/delete`, { back: '/admin/projects' }).expect(303);
      assert.match(single.headers.location, /^\/admin\/projects\/bulk\/confirm\?action=delete&ids=\d+$/);
    }
    assert.equal(await deletedCount([a.id, b.id]), 0);
  });

  test('hiding a published project first does not let it be deleted without a code', async () => {
    const p = await makeProject({ published: true });
    await projects.setProjectShown(p.id, false, { user: people.admin2.user });
    await staleCode(people.admin2);
    const posted = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(p.id)], confirmed: '1' }).expect(303);
    assert.match(posted.headers.location, /^\/mfa\?next=/);
    assert.equal(await deletedCount([p.id]), 0);
  });

  test('a draft goes without a code (Drafts’ Delete); a draft chosen with a live project needs one', async () => {
    const d = await makeProject({ draft: true });
    const live = await makeProject();
    await staleCode(people.admin2);
    const mixed = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(d.id), String(live.id)], confirmed: '1' }).expect(303);
    assert.match(mixed.headers.location, /^\/mfa\?next=/);
    assert.equal(await deletedCount([d.id, live.id]), 0);
    await form(people.admin2, `/admin/projects/${d.id}/delete`, { back: '/admin/projects/drafts' }).expect(303);
    assert.equal(await deletedCount([d.id]), 1);
    assert.match(await toastOf(people.admin2, '/admin/projects/drafts'), /^Deleted\./);
  });

  test('the All projects bar has no confirm dialog in front of Delete (the confirmation page asks)', async () => {
    const res = (await page(people.admin, '/admin/projects?select=1').expect(200)).text;
    const button = /<button[^>]*value="delete"[^>]*>/.exec(res)?.[0] ?? '';
    assert.ok(button, 'the Delete button is drawn');
    assert.ok(!button.includes('data-confirm'), button);
  });
});

// Drafts may be saved incomplete; a live project may not. A hand-made form that claims
// to save a live project as a draft must get the full validation, not the relaxed
// draft rules and not a database CHECK error page.
describe('a forged saveAs=draft on a live project (R19)', () => {
  test('gets the full rules: 422 with the goal messages, never the database CHECK; no draft defaults', async () => {
    const p = await makeProject({ published: true });
    const base = {
      name: p.name,
      projectTypeId: String(p.project_type_id),
      focusAreaId: String(p.focus_area_id),
      provinceId: String(p.province_id),
      areaLabel: p.area_label,
      status: 'active',
      startDate: '2026-06-01',
      saveAs: 'draft',
    };
    const res = await form(people.projectAdmin, `/admin/projects/${p.id}`, { ...base, progressMode: 'goal' }).expect(422);
    assert.match(res.text, /Choose the indicator the goal counts\./);
    assert.match(res.text, /Enter the target, a number above 0\./);
    // Without a status or a start date, a live project is not given Planned and today.
    const bare = await form(people.projectAdmin, `/admin/projects/${p.id}`, { ...base, status: '', startDate: '' }).expect(422);
    assert.match(bare.text, /Choose Planned, Active or Finished\./);
    const row = await db('projects').where({ id: p.id }).first();
    assert.deepEqual([row.status, row.progress_mode, row.is_draft, row.is_published], ['active', 'ongoing', false, true]);
    // A real Save of the same project still works and leaves it live.
    await form(people.projectAdmin, `/admin/projects/${p.id}`, { ...base, saveAs: 'live' }).expect(303);
    assert.equal((await db('projects').where({ id: p.id }).first()).is_draft, false);
    void today;
  });
});
