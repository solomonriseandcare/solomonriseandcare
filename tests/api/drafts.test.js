// Final polish R19 (FINAL_POLISH_NOTES call 3): + New project's "Save as draft" with
// only the database's fields, the Drafts tab, Add project (check-ins written, audited
// project.add_draft), and a draft never reaching the website, the map, follows, the
// inquiry form or the field app. The database refuses a published draft.

// What a draft is: a project saved half-finished (projects.is_draft). It needs only the
// columns the database requires, stays Planned, gets no check-ins and can never be
// published (a CHECK constraint enforces that). "Add project" turns it into a live
// project, writing its check-ins back to the start date.
//
// Set-up: one database (plain seed). Sessions from signedInCookie(); `editor` is an
// admin since R23. The before() hook adds a project type with no default area of work,
// so the tests can prove the area of work is still required. Drafts are saved through
// the real New project form (saveDraft below), as staff would.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { staffToday } = await import('../../src/services/checkins.js');
const projects = await import('../../src/services/projects.js');
const follow = await import('../../src/services/project-follow.js');
const crm = await import('../../src/services/crm.js');
const { insightsData } = await import('../../src/services/insights.js');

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
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const toastOf = async (who, url) => /class="toast__text">([^<]*)</.exec((await page(who, url).expect(200)).text)?.[1] ?? '';
const checkinCount = (projectId) =>
  db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', projectId).count({ n: '*' }).first().then((r) => Number(r.n));

/** Only what the database needs: name, kind, area of work, province, area label (start: today). */
// The smallest form a draft accepts, with a fresh name each call.
function required(overrides = {}) {
  seq += 1;
  return {
    name: `Draft ${process.pid}-${seq}`,
    projectTypeId: String(refs.other.id),
    focusAreaId: String(refs.focus.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    saveAs: 'draft',
    ...overrides,
  };
}

async function saveDraft(who, body) {
  const res = await form(who, '/admin/projects', body);
  assert.equal(res.status, 303, `saved (got ${res.status}: ${res.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0] ?? ''})`);
  return db('projects').where({ id: Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]) }).first();
}

before(async () => {
  people.admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  today = await staffToday();
  // "Other" has no default area of work, so it must be chosen (projects.focus_area_id is NOT NULL).
  const [other] = await db('project_types').insert({ name: `Other ${process.pid}`, default_focus_area_id: null }).returning('*');
  refs = {
    other,
    school: await db('project_types').where({ name: 'School / education' }).first(),
    focus: await db('focus_areas').where({ key: 'water' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// What saving a draft does and does not do. Rules that only make sense for a live
// project (a goal, the website and map switches, check-ins) wait for Add project, so a
// draft can be saved at any point without errors about things not decided yet.
describe('Save as draft (R19)', () => {
  test('the new-project page offers Add project, Save as draft and Cancel', async () => {
    const res = await page(people.editor, '/admin/projects/new').expect(200);
    assert.match(res.text, /<button form="project-form" type="submit" class="button button--primary" name="saveAs" value="live">Add project<\/button>/);
    assert.match(res.text, /<button form="project-form" type="submit" class="button" name="saveAs" value="draft" data-save-draft>Save as draft<\/button>/);
    assert.match(res.text, /<a class="button" href="\/admin\/projects">Cancel<\/a>/);
  });

  test('a draft saves with only the database fields: Planned, starting today, a slug, no check-ins, audited', async () => {
    const d = await saveDraft(people.editor, required());
    assert.equal(d.is_draft, true);
    assert.equal(d.is_published, false);
    assert.equal(d.status, 'planned');
    assert.equal(d.start_date, today);
    assert.match(d.slug, /^draft-\d+-\d+$/);
    assert.equal(await checkinCount(d.id), 0);
    const audit = await db('audit_log').where({ action: 'project.save_draft', entity_id: String(d.id) }).first();
    assert.ok(audit, 'audited project.save_draft');
    assert.match(await toastOf(people.editor, `/admin/projects/${d.id}`), /^Saved as a draft\./);
  });

  test('the area of work is still required when the kind has none; the name too', async () => {
    const noFocus = await form(people.editor, '/admin/projects', required({ focusAreaId: '' }));
    assert.equal(noFocus.status, 422);
    assert.match(noFocus.text, /Choose the focus area\./);
    const noName = await form(people.editor, '/admin/projects', required({ name: '' }));
    assert.equal(noName.status, 422);
    assert.match(noName.text, /Give the project a name\./);
  });

  test('page-only rules wait for Add project: an unfinished goal and a featured switch are kept off the draft', async () => {
    const d = await saveDraft(people.admin, required({ progressMode: 'goal', websiteSent: '1', isPublished: '1', featured: '1', status: 'active', startDate: daysFrom(today, -10) }));
    assert.equal(d.progress_mode, 'ongoing', 'an unfinished goal is kept as Ongoing on a draft');
    assert.equal(d.is_published, false, 'a draft is never on the website');
    assert.equal(await db('map_pins').where({ project_id: d.id }).first(), undefined, 'nor on the map');
    assert.equal(await checkinCount(d.id), 0, 'an active draft has no check-ins yet');
  });

  test('the database refuses a published draft', async () => {
    const d = await saveDraft(people.editor, required());
    await assert.rejects(db('projects').where({ id: d.id }).update({ is_published: true }), (err) => err.code === '23514' && err.constraint === 'projects_draft_not_published');
  });
});

// Drafts have their own tab (admins), are left out of All projects, and their page
// offers Add project instead of the live project's sections.
describe('the Drafts tab and the draft page (R19)', () => {
  test('lists drafts with kind and who saved them last; All projects does not', async () => {
    const d = await saveDraft(people.editor, required());
    const tab = (await page(people.editor, '/admin/projects/drafts').expect(200)).text;
    assert.ok(tab.includes(d.name));
    assert.ok(tab.includes(refs.other.name));
    assert.match(tab, /aria-current="page"[^>]*>Drafts|>Drafts</);
    assert.match(tab, new RegExp(`href="/admin/projects/${d.id}">Continue`));
    assert.ok(!(await projects.listProjectsTable()).some((r) => r.id === d.id));
    assert.ok(!(await page(people.editor, '/admin/projects').expect(200)).text.includes(d.name));
    await page(people.viewer, '/admin/projects/drafts').expect(403);
  });

  test('the draft page: Add project and Save draft, website switches off with "Add the project first", no Entries or Stories', async () => {
    const d = await saveDraft(people.editor, required());
    const res = (await page(people.editor, `/admin/projects/${d.id}`).expect(200)).text;
    assert.match(res, /name="saveAs" value="add">Add project<\/button>/);
    assert.match(res, /name="saveAs" value="draft" data-save-draft>Save draft<\/button>/);
    assert.match(res, /id="proj-published" name="isPublished" value="1" disabled/);
    assert.match(res, /Add the project first\. Off: hidden from the website, kept here\./);
    assert.doesNotMatch(res, /id="entries"|id="stories"/);
    assert.match(res, /<span class="badge badge--waiting">Draft<\/span>/);
  });

  test('Add project: no longer a draft, check-ins written back to the start, audited project.add_draft', async () => {
    const d = await saveDraft(people.editor, required({ status: 'active', startDate: daysFrom(today, -40), projectTypeId: String(refs.school.id), focusAreaId: '' }));
    assert.equal(await checkinCount(d.id), 0);
    const res = await form(people.editor, `/admin/projects/${d.id}`, { ...required({ name: d.name, status: 'active', startDate: daysFrom(today, -40), projectTypeId: String(refs.school.id), focusAreaId: '' }), saveAs: 'add', expectedUpdatedAt: d.updated_at.toISOString() });
    assert.equal(res.status, 303);
    const after = await db('projects').where({ id: d.id }).first();
    assert.equal(after.is_draft, false);
    assert.ok((await checkinCount(d.id)) >= 2, 'the Monthly update has its past dates');
    assert.ok(await db('audit_log').where({ action: 'project.add_draft', entity_id: String(d.id) }).first());
    assert.match(await toastOf(people.editor, `/admin/projects/${d.id}`), /^Project added\./);
    // "Back to draft" is not offered: saveAs=draft on a live project changes nothing of that.
    await form(people.editor, `/admin/projects/${d.id}`, { ...required({ name: d.name, status: 'active', startDate: daysFrom(today, -40), projectTypeId: String(refs.school.id), focusAreaId: '' }), saveAs: 'draft' });
    assert.equal((await db('projects').where({ id: d.id }).first()).is_draft, false);
  });

  test('Delete from the Drafts tab sends it to Recently deleted (admins)', async () => {
    const d = await saveDraft(people.admin, required());
    await form(people.viewer, `/admin/projects/${d.id}/delete`, { back: '/admin/projects/drafts' }).expect(403);
    const res = await form(people.admin, `/admin/projects/${d.id}/delete`, { back: '/admin/projects/drafts' }).expect(303);
    assert.equal(res.headers.location, '/admin/projects/drafts');
    assert.ok((await db('projects').where({ id: d.id }).first()).deleted_at);
    assert.ok(!(await page(people.admin, '/admin/projects/drafts').expect(200)).text.includes(d.name));
  });
});

// D8's live-project rule from the outside: no public page, map pin, inquiry-form choice,
// follow, nightly check-ins, Data page row or field app project. (The two comments below
// about assertions turning on at integration are history: integration has happened and
// all three tests run normally.)
describe('a draft reaches nobody outside the admin (D8)', () => {
  test('not the website, the map, the inquiry form, follows or check-in generation', async () => {
    const d = await saveDraft(people.admin, required({ status: 'active', startDate: daysFrom(today, -30) }));
    await request.get(`/projects/${d.slug}`).expect(404);
    assert.ok(!(await request.get('/api/public/map-pins').expect(200)).body.features.some((f) => f.properties.projectSlug === d.slug));
    assert.ok(!(await crm.listPublicProjects()).some((p) => p.id === d.id), 'not a choice on the inquiry form');
    const [rec] = await db('crm_records').insert({ display_name: 'Follower', record_kind: 'individual', relationship_type: 'donor', country_code: (await db('countries').first('code')).code }).returning('id');
    const [contact] = await db('crm_contacts').insert({ record_id: rec.id, name: 'Follower' }).returning('id');
    const out = await db.transaction((trx) => follow.recordFollow(trx, { projectId: d.id, contactId: contact.id }));
    assert.equal(out.followed, false, 'a draft cannot be followed');
    const { generateAllCheckins } = await import('../../src/services/checkins.js');
    await generateAllCheckins();
    assert.equal(await checkinCount(d.id), 0, 'the nightly run writes nothing for a draft');
  });

  // Data's project progress list is the data lane's file (insights.js, D8); this turns
  // on at integration (NOTES/lanes/projects-requests.md).
  test('not the Data page (data lane, insights.js)', async () => {
    const d = await saveDraft(people.admin, required({ status: 'active', startDate: daysFrom(today, -30) }));
    const data = JSON.stringify(await insightsData('30d'));
    assert.ok(!data.includes(d.name), 'not on the Data page');
  });

  // The field lane applies the live rule in src/services/sync.js (D8, R19); this
  // assertion turns on at integration (NOTES/lanes/projects-requests.md).
  test('not the field app bootstrap (field lane, sync.js)', async () => {
    const d = await saveDraft(people.admin, required({ status: 'active' }));
    await db('project_assignments').insert({ project_id: d.id, user_id: people.field.id });
    const res = await request.get('/api/field/bootstrap').set('Cookie', people.field.cookie).set('X-SRCA-Client', 'field').expect(200);
    assert.ok(!res.body.projects.some((p) => p.id === d.id));
  });
});

// The website switch itself refuses a draft or a deleted project, whichever screen calls it.
describe('the Website editor\'s switch (setProjectShown)', () => {
  test('refuses to show a draft or a deleted project, with a plain reason', async () => {
    const d = await saveDraft(people.admin, required());
    await assert.rejects(projects.setProjectShown(d.id, true, { user: people.admin.user }), { status: 409, code: 'project_draft' });
    const e = await saveDraft(people.admin, required());
    await projects.deleteProject(e.id, { user: people.admin.user });
    await assert.rejects(projects.setProjectShown(e.id, true, { user: people.admin.user }), { status: 409, code: 'project_deleted' });
  });
});
