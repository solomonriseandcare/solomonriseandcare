// Final polish R17 and R18: All projects' Select more → Delete (a fresh sign-in code for
// every Delete but a draft's: projects-decisions #14), the "Hidden from the website"
// words and filter, the followers line, Recently deleted (Restore puts back what Delete
// took; Delete for good keeps consent records and the audit log) and the deleted.purge
// job's exact predicate.

// How deleting works: Delete is a soft delete. It stamps projects.deleted_at (and
// remembers whether the project was on the website and which map pin it had), takes it
// off every public page, the map and the public totals, and stops its check-ins. It
// sits in Recently deleted, where Restore puts everything back. Delete for good, or the
// nightly deleted.purge job 30 days on, removes it for real, but consent records and
// the audit log are always kept.
//
// Set-up: one database with seed-demo.sql (the test uses the seeded, published and
// featured "Books by canoe" project). Sessions come from signedInCookie(); staleCode and
// freshCode move the session's mfaAt to test the sign-in-code rule without waiting.
// Each test makes its own projects with makeProject().
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { signedInCookie } = await import('../helpers/auth.js');
const projects = await import('../../src/services/projects.js');
const { generateAllCheckins, staffToday } = await import('../../src/services/checkins.js');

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
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const toastOf = async (who, url = '/admin/projects') => /class="toast__text">([^<]*)</.exec((await page(who, url).expect(200)).text)?.[1] ?? '';
const daysAgo = (n) => new Date(Date.now() - n * 86400e3);

/** Age this person's sign-in code past the 15 minutes (DECISIONS §97). */
async function staleCode(who) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [
    Date.now() - 16 * 60 * 1000,
    String(who.id),
  ]);
}
async function freshCode(who) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [Date.now(), String(who.id)]);
}

/** A real (not example) active project with a Monthly update rule. */
async function makeProject({ published = false, draft = false, status = 'active', start = '2026-06-01' } = {}) {
  seq += 1;
  const [p] = await db('projects')
    .insert({
      slug: `del-${process.pid}-${seq}`,
      name: `Deleted test ${process.pid}-${seq}`,
      project_type_id: refs.type.id,
      focus_area_id: refs.type.default_focus_area_id,
      province_id: refs.province.id,
      area_label: 'Auki area, Malaita',
      status,
      start_date: start,
      is_published: published,
      is_draft: draft,
    })
    .returning('*');
  await db('project_checkin_rules').insert({ project_id: p.id, name: 'Monthly update', entry_type: 'visit', schedule: 'monthly', start_date: start, first_due_offset_days: 0 });
  return p;
}

/** An approved entry on a project, with a number for a metric. */
async function approvedEntry(projectId, { metricId = null, value = 0 } = {}) {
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
  if (metricId) await db('field_metric_values').insert({ report_id: id, metric_definition_id: metricId, value });
  return id;
}

async function publicMetric(key) {
  const [m] = await db('metric_definitions').insert({ key, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, approved_at: new Date() }).returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: m.id, version_no: 1, label: `Label ${key}`, definition_text: '' }).returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}
const publicValue = async (key) => {
  const res = await request.get('/api/public/results').expect(200);
  return res.body.find((r) => r.key === key)?.value ?? null;
};

before(async () => {
  people.admin = await session(['admin']);
  people.admin2 = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  today = await staffToday();
  refs = {
    type: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// The list's words and filter for projects that are kept but not on the website, and the
// follower count (people who asked for updates and have not stopped).
describe('All projects: words, filter and followers (R17)', () => {
  test('"Hidden from the website" replaces "Archived", with a filter All / On the website / Hidden from the website', async () => {
    const shown = await makeProject({ published: true });
    const hidden = await makeProject({ published: false });
    const all = (await page(people.admin, '/admin/projects').expect(200)).text;
    assert.doesNotMatch(all, /Archived/);
    assert.match(all, /<span class="badge badge--off">Hidden from the website<\/span>/);
    assert.match(all, /<option value="hidden">Hidden from the website<\/option>/);
    assert.ok(all.includes(shown.name) && all.includes(hidden.name));
    const on = (await page(people.admin, '/admin/projects?website=on').expect(200)).text;
    assert.ok(on.includes(shown.name) && !on.includes(hidden.name));
    const off = (await page(people.admin, '/admin/projects?website=hidden').expect(200)).text;
    assert.ok(!off.includes(shown.name) && off.includes(hidden.name));
    assert.match(off, /<option value="hidden" selected>/);
    // A made-up filter is "All", never an error.
    await page(people.admin, '/admin/projects?website=%3Cx%3E').expect(200);
    const one = (await page(people.admin, `/admin/projects/${hidden.id}`).expect(200)).text;
    assert.match(one, /<span class="badge badge--off">Hidden from the website<\/span>/);
    assert.match(one, /Off: hidden from the website, kept here\./);
  });

  test('Select more is offered to admins only; without JavaScript ?select=1 draws the boxes', async () => {
    const p = await makeProject();
    const off = (await page(people.admin, '/admin/projects').expect(200)).text;
    assert.match(off, /href="\/admin\/projects\?select=1"[^>]*data-select-toggle/);
    const on = (await page(people.admin, '/admin/projects?select=1').expect(200)).text;
    assert.match(on, new RegExp(`name="ids" value="${p.id}" form="bulk-form"`));
    assert.match(on, /<form class="bulk-bar" id="bulk-form" method="post" action="\/admin\/projects\/bulk"/);
    assert.match(on, /name="action" value="delete"/);
    // A viewer reads All projects without Select more; a Website editor does not open it (R23).
    const viewer = (await page(people.viewer, '/admin/projects?select=1').expect(200)).text;
    assert.doesNotMatch(viewer, /data-select-toggle|bulk-form/);
    await page(people.editor, '/admin/projects?select=1').expect(403);
  });

  test('"N people follow this project" counts followers who have not stopped', async () => {
    const p = await makeProject({ published: true });
    const country = (await db('countries').first('code')).code;
    const contacts = [];
    for (let i = 0; i < 3; i += 1) {
      const [r] = await db('crm_records').insert({ display_name: `Follower ${seq}-${i}`, record_kind: 'individual', relationship_type: 'donor', country_code: country }).returning('id');
      const [c] = await db('crm_contacts').insert({ record_id: r.id, name: `Follower ${seq}-${i}` }).returning('id');
      contacts.push(c.id);
    }
    await db('project_followers').insert([
      { project_id: p.id, contact_id: contacts[0] },
      { project_id: p.id, contact_id: contacts[1] },
      { project_id: p.id, contact_id: contacts[2], stopped_at: new Date(), stop_reason: 'unsubscribe' },
    ]);
    const shown = (await page(people.viewer, `/admin/projects/${p.id}`).expect(200)).text;
    assert.match(shown, /2 people follow this project\./);
    await db('project_followers').where({ project_id: p.id, contact_id: contacts[1] }).update({ stopped_at: new Date(), stop_reason: 'staff' });
    assert.match((await page(people.viewer, `/admin/projects/${p.id}`).expect(200)).text, /1 person follows this project\./);
  });
});

// Bulk delete: more than one project always goes through a confirmation page, every
// Delete except a draft's needs a fresh sign-in code, ids are checked (no SQL in them),
// and a project already deleted is skipped and reported, not deleted twice.
describe('Select more → Delete (R17, D1)', () => {
  test('three chosen, one already deleted: two project.delete rows and "2 deleted. 1 skipped: already deleted."', async () => {
    const [a, b, c] = [await makeProject(), await makeProject({ published: true }), await makeProject()];
    await projects.deleteProject(c.id, { user: people.admin.user });
    await freshCode(people.admin);
    const ids = [String(a.id), String(b.id), String(c.id)];
    // More than one: the POST alone changes nothing and goes to the confirmation page.
    const first = await form(people.admin, '/admin/projects/bulk', { action: 'delete', ids, back: '/admin/projects?select=1' }).expect(303);
    assert.match(first.headers.location, /^\/admin\/projects\/bulk\/confirm\?action=delete&ids=\d+&ids=\d+&ids=\d+&back=%2Fadmin%2Fprojects$/);
    assert.equal((await db('projects').where({ id: a.id }).first()).deleted_at, null);
    const confirmPage = (await page(people.admin, first.headers.location).expect(200)).text;
    assert.match(confirmPage, /Delete 3 projects\?/);
    assert.ok(confirmPage.includes(a.name) && confirmPage.includes(b.name));
    const done = await form(people.admin, '/admin/projects/bulk', { action: 'delete', ids, back: '/admin/projects', confirmed: '1' }).expect(303);
    assert.equal(done.headers.location, '/admin/projects');
    assert.equal(await toastOf(people.admin), '2 deleted. 1 skipped: already deleted.');
    const rows = await db('audit_log').where({ action: 'project.delete' }).whereIn('entity_id', ids).select('entity_id', 'before', 'actor_user_id');
    assert.equal(rows.filter((r) => r.entity_id !== String(c.id)).length, 2, 'one row each for the two deleted now');
    assert.equal(rows.filter((r) => r.entity_id === String(c.id)).length, 1, 'none more for the one already deleted');
    const bRow = rows.find((r) => r.entity_id === String(b.id));
    assert.equal(bRow.before.is_published, true, 'the prior state is in before');
    const bAfter = await db('projects').where({ id: b.id }).first();
    assert.ok(bAfter.deleted_at && bAfter.deleted_was_published === true && bAfter.is_published === false && Number(bAfter.deleted_by) === people.admin.id);
  });

  test('without a fresh sign-in code: the GET page and a direct POST are refused, nothing deleted', async () => {
    const [a, b] = [await makeProject(), await makeProject()];
    await staleCode(people.admin2);
    const ids = [String(a.id), String(b.id)];
    const get = await page(people.admin2, `/admin/projects/bulk/confirm?action=delete&ids=${a.id}&ids=${b.id}`).expect(303);
    assert.match(get.headers.location, /^\/mfa\?next=/);
    const post = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids, confirmed: '1' }).expect(303);
    assert.match(post.headers.location, /^\/mfa\?next=/);
    // One project on the website needs the code too.
    const pub = await makeProject({ published: true });
    const one = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(pub.id)], confirmed: '1' }).expect(303);
    assert.match(one.headers.location, /^\/mfa\?next=/);
    assert.equal(await db('projects').whereIn('id', [a.id, b.id, pub.id]).whereNotNull('deleted_at').count({ n: '*' }).first().then((r) => Number(r.n)), 0);
  });

  test('one hidden project needs the fresh code too (review finding); a draft does not; an editor or a viewer is refused', async () => {
    const p = await makeProject();
    await staleCode(people.admin2);
    const asked = await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(p.id)] }).expect(303);
    assert.match(asked.headers.location, /^\/admin\/projects\/bulk\/confirm\?action=delete&ids=\d+/);
    assert.equal((await db('projects').where({ id: p.id }).first()).deleted_at, null);
    const draft = await makeProject({ draft: true });
    await form(people.admin2, '/admin/projects/bulk', { action: 'delete', ids: [String(draft.id)] }).expect(303);
    assert.ok((await db('projects').where({ id: draft.id }).first()).deleted_at, 'a draft goes after the confirm dialog alone');
    const q = await makeProject();
    await form(people.editor, '/admin/projects/bulk', { action: 'delete', ids: [String(q.id)] }).expect(403);
    await form(people.viewer, '/admin/projects/bulk', { action: 'delete', ids: [String(q.id)] }).expect(403);
    await form(people.admin, '/admin/projects/bulk', { action: 'archive', ids: [String(q.id)] }).expect(422);
    await form(people.admin, '/admin/projects/bulk', { action: 'delete', ids: ['1; drop table projects'] }).expect(422);
    assert.equal((await db('projects').where({ id: q.id }).first()).deleted_at, null);
  });
});

// The full round trip on a real published project: everything Delete takes away (page,
// pin, public totals, To review, check-ins) and Restore must put back. Delete for good
// is checked for what it keeps: the consent records (unlinked) and the audit trail.
describe('Recently deleted (R18)', () => {
  test('a published, featured project with approved entries: Delete takes it off the site, the map and the totals; Restore puts it all back', async () => {
    const p = await db('projects').where({ slug: 'books-by-canoe' }).first();
    assert.ok(p.is_published, 'the seed project is on the website');
    const pin = await db('map_pins').where({ project_id: p.id }).whereNull('deleted_at').first('id');
    assert.ok(pin, 'and featured on the map');
    const pinsBefore = (await request.get('/api/public/map-pins').expect(200)).body.features.map((f) => f.properties.projectSlug);
    assert.ok(pinsBefore.includes('books-by-canoe'));
    const key = `del_total_${process.pid}`;
    const m = await publicMetric(key);
    await approvedEntry(p.id, { metricId: m, value: 40 });
    assert.equal(await publicValue(key), 40);
    await request.get('/projects/books-by-canoe').expect(200);

    await projects.deleteProject(p.id, { user: people.admin.user });
    const del = await db('projects').where({ id: p.id }).first();
    assert.deepEqual([del.is_published, del.deleted_was_published, Number(del.deleted_pin_id)], [false, true, Number(pin.id)]);
    assert.ok((await db('map_pins').where({ id: pin.id }).first()).deleted_at, 'the pin is removed');
    assert.ok(!(await request.get('/api/public/map-pins').expect(200)).body.features.some((f) => f.properties.projectSlug === 'books-by-canoe'));
    await request.get('/projects/books-by-canoe').expect(404);
    assert.equal(await publicValue(key), null, 'its approved figures leave the public totals');
    // Readers in this lane's files leave it out (D8).
    assert.ok(!(await projects.listProjectsTable()).some((r) => r.id === p.id));
    assert.ok(!(await page(people.admin, '/admin/projects/stories').expect(200)).text.includes(`value="${p.id}"`));
    // Its page opens read-only for admins, with Restore; others get 404.
    const shown = (await page(people.admin, `/admin/projects/${p.id}`).expect(200)).text;
    assert.match(shown, /This project is in Recently deleted\./);
    assert.match(shown, /Restore it/);
    assert.match(shown, /<fieldset class="proj-form__all" disabled>/);
    await page(people.viewer, `/admin/projects/${p.id}`).expect(404);
    await page(people.editor, `/admin/projects/${p.id}`).expect(403); // R23: no Projects at all
    const listed = (await page(people.admin, '/admin/projects/deleted').expect(200)).text;
    assert.ok(listed.includes('Books by canoe'));
    assert.match(listed, /Kept for the record: it has approved field entries/);
    // A Save of the open page is refused.
    await form(people.admin, `/admin/projects/${p.id}`, { name: 'x' }).expect(422);

    // Check-ins missed meanwhile: the nightly run skips it; Restore writes them.
    await db('checkins').whereIn('rule_id', db('project_checkin_rules').where({ project_id: p.id }).select('id')).where('due_date', '>', today).del();
    await generateAllCheckins();
    const upcoming = () => db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', p.id).where('c.due_date', '>', today).count({ n: '*' }).first().then((r) => Number(r.n));
    assert.equal(await upcoming(), 0, 'no check-ins for a deleted project');

    await freshCode(people.admin);
    await form(people.admin, '/admin/projects/deleted/bulk', { action: 'restore', ids: [String(p.id)], back: '/admin/projects/deleted' }).expect(303);
    const toast = await toastOf(people.admin, '/admin/projects/deleted');
    assert.match(toast, /^1 restored\./);
    assert.match(toast, /\d+ upcoming check-ins? written\./);
    const back = await db('projects').where({ id: p.id }).first();
    assert.deepEqual([back.deleted_at, back.is_published, back.deleted_pin_id], [null, true, null]);
    assert.equal((await db('map_pins').where({ id: pin.id }).first()).deleted_at, null, 'the pin is back');
    assert.ok((await request.get('/api/public/map-pins').expect(200)).body.features.some((f) => f.properties.projectSlug === 'books-by-canoe'));
    await request.get('/projects/books-by-canoe').expect(200);
    assert.equal(await publicValue(key), 40, 'and its figures count again');
    assert.ok((await upcoming()) > 0, 'check-ins regenerated');
    const audit = await db('audit_log').where({ action: 'project.restore', entity_id: String(p.id) }).first();
    assert.equal(audit.after.is_published, true);
  });

  test('a deleted draft comes back a draft, off the website', async () => {
    const d = await makeProject({ draft: true });
    await projects.deleteProject(d.id, { user: people.admin.user });
    const out = await projects.restoreProject(d.id, { user: people.admin.user });
    assert.equal(out.republished, false);
    const row = await db('projects').where({ id: d.id }).first();
    assert.deepEqual([row.is_draft, row.is_published, row.deleted_at], [true, false, null]);
  });

  test('Delete for good: a fresh code on the GET page and the POST; consent records and the audit log are kept', async () => {
    const p = await makeProject({ published: true });
    const reportId = await approvedEntry(p.id);
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Example Mary', relationship: 'self', subject_kind: 'adult', allows_photo: true, method: 'verbal_recorded_by_staff', obtained_by: people.field.id, obtained_at: new Date(), report_id: reportId })
      .returning('id');
    await projects.deleteProject(p.id, { user: people.admin.user });
    await staleCode(people.admin2);
    const get = await page(people.admin2, `/admin/projects/deleted/bulk/confirm?action=purge&ids=${p.id}`).expect(303);
    assert.match(get.headers.location, /^\/mfa\?next=/);
    const post = await form(people.admin2, '/admin/projects/deleted/bulk', { action: 'purge', ids: [String(p.id)], confirmed: '1' }).expect(303);
    assert.match(post.headers.location, /^\/mfa\?next=/);
    assert.ok(await db('projects').where({ id: p.id }).first(), 'nothing deleted with an old code');
    // Without confirmed=1 even a fresh code goes to the page first.
    await freshCode(people.admin2);
    const first = await form(people.admin2, '/admin/projects/deleted/bulk', { action: 'purge', ids: [String(p.id)] }).expect(303);
    assert.match(first.headers.location, /^\/admin\/projects\/deleted\/bulk\/confirm\?action=purge/);
    const confirmPage = (await page(people.admin2, first.headers.location).expect(200)).text;
    assert.match(confirmPage, /Delete 1 project for good\?/);
    await form(people.editor, '/admin/projects/deleted/bulk', { action: 'purge', ids: [String(p.id)], confirmed: '1' }).expect(403);
    await form(people.admin2, '/admin/projects/deleted/bulk', { action: 'purge', ids: [String(p.id)], confirmed: '1' }).expect(303);
    assert.equal(await toastOf(people.admin2, '/admin/projects/deleted'), '1 deleted for good.');
    assert.equal(await db('projects').where({ id: p.id }).first(), undefined);
    assert.equal(await db('field_reports').where({ id: reportId }).first(), undefined);
    const kept = await db('consent_records').where({ id: consent.id }).first();
    assert.ok(kept, 'the consent record is kept');
    assert.equal(kept.report_id, null);
    const trail = await db('audit_log').where({ entity_type: 'project', entity_id: String(p.id) }).pluck('action');
    assert.ok(trail.includes('project.delete') && trail.includes('project.purge'));
    // Only a project in Recently deleted can go for good.
    const live = await makeProject();
    await assert.rejects(projects.purgeProject(live.id, { user: people.admin.user }), { status: 409 });
  });

  test('entries of a deleted project leave To review and are not approved until it is restored', async () => {
    const p = await makeProject();
    await db('project_assignments').insert({ project_id: p.id, user_id: people.field.id });
    const id = randomUUID();
    await db('field_reports').insert({ id, project_id: p.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: today, gps_status: 'skipped', status: 'pending_review', note: 'Waiting', client_app_version: 'test' });
    assert.match((await page(people.admin, '/admin/projects/review').expect(200)).text, new RegExp(id));
    await projects.deleteProject(p.id, { user: people.admin.user });
    assert.doesNotMatch((await page(people.admin, '/admin/projects/review').expect(200)).text, new RegExp(id));
    const { approveEntry } = await import('../../src/services/reports.js');
    await assert.rejects(approveEntry(id, { expectedVersion: 1 }, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
  });
});

// The job only purges projects deleted more than 30 days ago that have no approved
// entries (those are kept for the record). The clock is passed in, and the race test
// proves a Restore that commits while the purge waits on the row lock wins.
describe('the deleted.purge job (R18): the exact predicate', () => {
  test('purges a deleted draft and a deleted project without entries 31 days on; leaves every other case alone', async () => {
    const deletedDraft = await makeProject({ draft: true });
    const deletedPlain = await makeProject();
    const oldHidden = await makeProject(); // unpublished, never deleted
    const oldDraft = await makeProject({ draft: true }); // a draft, never deleted
    const recent = await makeProject();
    const withApproved = await makeProject();
    await approvedEntry(withApproved.id);
    await db('projects').whereIn('id', [oldHidden.id, oldDraft.id]).update({ created_at: daysAgo(400), updated_at: daysAgo(400) });
    for (const p of [deletedDraft, deletedPlain, recent, withApproved]) await projects.deleteProject(p.id, { user: people.admin.user });
    await db('projects').whereIn('id', [deletedDraft.id, deletedPlain.id, withApproved.id]).update({ deleted_at: daysAgo(31) });
    await db('projects').where({ id: recent.id }).update({ deleted_at: daysAgo(29) });

    const out = await projects.purgeDeletedProjects({ now: new Date() });
    assert.ok(out.purged >= 2);
    const left = new Set((await db('projects').whereIn('id', [deletedDraft.id, deletedPlain.id, oldHidden.id, oldDraft.id, recent.id, withApproved.id]).pluck('id')).map(Number));
    assert.ok(!left.has(deletedDraft.id) && !left.has(deletedPlain.id), 'the two are deleted for good');
    for (const p of [oldHidden, oldDraft, recent, withApproved]) assert.ok(left.has(p.id), `kept: ${p.name}`);
    const audit = await db('audit_log').where({ action: 'project.purge', entity_id: String(deletedPlain.id) }).first();
    assert.equal(audit.actor_label, 'system');
    assert.equal(audit.actor_user_id, null);
    // The clock is injected: 29 days ago is 31 days ago two days later.
    await projects.purgeDeletedProjects({ now: new Date(Date.now() + 3 * 86400e3) });
    assert.equal(await db('projects').where({ id: recent.id }).first(), undefined);
  });

  test('a project restored while the purge runs stays (the row lock and the predicate checked again)', async () => {
    const p = await makeProject();
    await projects.deleteProject(p.id, { user: people.admin.user });
    await db('projects').where({ id: p.id }).update({ deleted_at: daysAgo(40) });
    const trx = await db.transaction();
    await trx('projects').where({ id: p.id }).forNoKeyUpdate().first('id');
    await trx('projects').where({ id: p.id }).update({ deleted_at: null, deleted_by: null, deleted_was_published: null, deleted_pin_id: null });
    const purging = projects.purgeDeletedProjects({ now: new Date() });
    await new Promise((r) => setTimeout(r, 300));
    await trx.commit();
    await purging;
    const row = await db('projects').where({ id: p.id }).first();
    assert.ok(row, 'the restore won');
    assert.equal(row.deleted_at, null);
  });
});
