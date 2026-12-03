// Admin → Projects (brief 2.3) through the project page's one form: creating a project
// writes its Monthly update check-in and its check-ins, the same name twice gets two
// addresses, a small business gets its business profile, status and date changes
// touch upcoming check-ins only, someone who is not field staff can't join a field
// team, the summary is published straight away, and who may do what.
//
// Set-up: one app and database for the file and ready sessions from signedInCookie
// (the "editor" is an admin since R23). Projects are made by posting the real project
// page form (pageForm below), so each test exercises the same validation, check-in
// writing and audit as a person pressing Save. A few cases call the services
// (createProject, updateProject, createProjectRule) directly. "today" is the staff
// day from the database, so due dates match whatever the machine's clock zone.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { staffToday, createProjectRule } = await import('../../src/services/checkins.js');
const { createProject, updateProject } = await import('../../src/services/projects.js');

const people = {};
let refs;
let today;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

let nameSeq = 0;
// The project page's form with sensible defaults: a School project started 75 days
// ago, with an exact point and the "sent" markers each section of the form posts.
// overrides changes any field.
function pageForm(overrides = {}) {
  nameSeq += 1;
  const startDate = overrides.startDate ?? daysFrom(today, -75);
  return {
    name: `Project ${process.pid}-${nameSeq}`,
    projectTypeId: String(refs.school.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate,
    exactLat: '-8.7712',
    exactLon: '160.7049',
    teamSent: '1',
    indicatorsSent: '1',
    websiteSent: '1',
    progressMode: 'ongoing',
    ...overrides,
  };
}

async function create(who, overrides) {
  const res = await form(who, '/admin/projects', pageForm(overrides));
  assert.equal(res.status, 303, `created (got ${res.status})`);
  const id = Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]);
  return db('projects').where({ id }).first();
}

// Every check-in of a project, oldest first, with its rule's name.
const checkinsOf = (projectId) =>
  db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', projectId).orderBy(['c.due_date', 'c.id']).select('c.id', 'c.due_date', 'r.name');

before(async () => {
  people.admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    business: await db('project_types').where({ name: 'Small business' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// A new project gets one "Monthly update" rule and its past and upcoming check-ins
// at once, so the field app and the To do list have something to show from day one.
describe('creating a project', () => {
  test('writes one Monthly update rule and its check-ins back to the start (no plan template)', async () => {
    const project = await create(people.editor);
    const rules = await db('project_checkin_rules').where({ project_id: project.id }).select('*');
    assert.equal(rules.length, 1);
    assert.equal(rules[0].name, 'Monthly update');
    assert.equal(rules[0].schedule, 'monthly');
    assert.equal(rules[0].from_template_rule_id, null);
    const past = (await checkinsOf(project.id)).filter((c) => c.due_date <= today);
    assert.equal(past.length, 3, 'three monthly dates in 75 days, written as a new plan');
    const audit = await db('audit_log').where({ action: 'project.create', entity_id: String(project.id) }).first();
    assert.equal(audit.actor_user_id, people.editor.id);
  });

  test('createProject (Data, the board, the loader) also writes one Monthly update', async () => {
    const out = await createProject(
      { name: `Service ${process.pid}`, projectTypeId: refs.school.id, provinceId: refs.province.id, areaLabel: 'Honiara', status: 'planned', startDate: today, isPublished: false, isExample: false },
      { user: people.admin.user },
    );
    assert.ok(out.scheduleRuleId);
    const rule = await db('project_checkin_rules').where({ id: out.scheduleRuleId }).first();
    assert.equal(rule.schedule, 'monthly');
  });

  test('the same name twice gets two web addresses', async () => {
    const a = await create(people.editor, { name: 'Rainwater tanks' });
    const b = await create(people.editor, { name: 'Rainwater tanks' });
    assert.equal(a.slug, 'rainwater-tanks');
    assert.equal(b.slug, 'rainwater-tanks-2');
  });

  test('a small business gets a business profile with a first draft', async () => {
    const project = await create(people.admin, { projectTypeId: String(refs.business.id), name: 'Bakery' });
    const profile = await db('business_profiles').where({ project_id: project.id }).first();
    assert.ok(profile);
    const version = await db('business_profile_versions').where({ id: profile.draft_version_id }).first();
    assert.equal(version.name, 'Bakery');
    assert.equal(profile.published_version_id, null, 'not public until someone publishes it');
    const jobs = await db('focus_areas').where({ key: 'jobs' }).first();
    assert.equal(project.focus_area_id, jobs.id, 'focus comes from the type when none is chosen');
  });

  test('only one of latitude and longitude is refused', async () => {
    const half = await form(people.editor, '/admin/projects', pageForm({ exactLon: '' }));
    assert.equal(half.status, 422);
    assert.match(half.text, /Enter both latitude and longitude/);
  });

  test('viewers can look but not add; field staff cannot open the admin', async () => {
    await page(people.viewer, '/admin/projects').expect(200);
    await page(people.viewer, '/admin/projects/new').expect(403);
    assert.equal((await form(people.viewer, '/admin/projects', pageForm())).status, 403);
    await page(people.field, '/admin/projects').expect(403);
  });
});

// Changes only ever touch upcoming check-ins: past ones are history (kept, sent or
// missed) and are never rewritten. Edits name the updated_at they started from, so a
// stale form is refused.
describe('changing a project', () => {
  test('pausing removes upcoming check-ins without an update; active again brings back future ones only', async () => {
    const project = await create(people.editor);
    const before = await checkinsOf(project.id);
    const past = before.filter((c) => c.due_date <= today);
    const base = { name: project.name, projectTypeId: refs.school.id, provinceId: refs.province.id, areaLabel: project.area_label, startDate: project.start_date, isPublished: false, isExample: false };
    await updateProject(project.id, { ...base, status: 'paused' }, { user: people.editor.user });
    assert.deepEqual(await checkinsOf(project.id), past, 'only past check-ins remain while paused');
    await updateProject(project.id, { ...base, status: 'active' }, { user: people.editor.user });
    const again = await checkinsOf(project.id);
    assert.deepEqual(again.filter((c) => c.due_date <= today), past, 'the past is unchanged');
    assert.deepEqual(
      again.filter((c) => c.due_date > today).map((c) => c.due_date),
      before.filter((c) => c.due_date > today).map((c) => c.due_date),
      'the same upcoming dates come back',
    );
  });

  test('Paused is not offered on the page unless the project is paused now', async () => {
    const project = await create(people.editor);
    const res = await page(people.editor, `/admin/projects/${project.id}`).expect(200);
    assert.doesNotMatch(res.text, /name="status" value="paused"/);
    assert.match(res.text, /name="status" value="completed"[^>]*>\s*<span>Finished</);
    const fresh = await db('projects').where({ id: project.id }).first();
    const refused = await form(people.editor, `/admin/projects/${project.id}`, pageForm({ name: project.name, status: 'paused', expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(refused.status, 422);
  });

  test('moving the start date through the page re-dates the upcoming check-ins', async () => {
    const project = await create(people.editor);
    const { rule } = await createProjectRule(project.id, { name: 'Site visit', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 80 }, { user: people.admin.user });
    const visit = await db('checkins').where({ rule_id: rule.id }).first();
    assert.equal(visit.due_date, daysFrom(today, 5));
    const fresh = await db('projects').where({ id: project.id }).first();
    // Both check-ins stay (a project has several, Julian 2026-12-02); they count from
    // the new start, so the one-time visit nobody sent moves with it (the same check-in).
    const res = await form(people.editor, `/admin/projects/${project.id}`, pageForm({ name: project.name, startDate: daysFrom(today, -65), expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303);
    assert.equal(await db('project_checkin_rules').where({ project_id: project.id, is_active: true }).count({ n: '*' }).first().then((r) => Number(r.n)), 2);
    assert.deepEqual(await db('checkins').where({ rule_id: rule.id }).select('id', 'due_date'), [{ id: visit.id, due_date: daysFrom(today, 15) }]);
    const monthly = (await checkinsOf(project.id)).filter((c) => c.name === 'Monthly update');
    assert.ok(monthly.every((c) => (Date.parse(c.due_date) - Date.parse(daysFrom(today, -65))) % 86400e3 === 0));
  });

  test('the summary is published straight away (no approval queue)', async () => {
    const project = await create(people.editor);
    const fresh = await db('projects').where({ id: project.id }).first();
    const res = await form(people.editor, `/admin/projects/${project.id}`, pageForm({ name: project.name, summary: 'Families get clean water at home.', expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303);
    const after = await db('projects').where({ id: project.id }).first();
    assert.equal(after.published_version_id, after.draft_version_id);
    const v = await db('project_versions').where({ id: after.published_version_id }).first();
    assert.equal(v.summary, 'Families get clean water at home.');
  });
});

// Only accounts with the field role may join a field team, because the field team
// decides who sees the project in the field app.
describe('field team', () => {
  test('only people who can use the field app can join; the page says so', async () => {
    const project = await create(people.editor);
    const res = await form(people.editor, '/admin/projects', pageForm({ team: [String(people.viewer.id)] }));
    assert.equal(res.status, 422);
    assert.match(res.text, /Only people who can use Rise On The Go can join a field team/);
    const fresh = await db('projects').where({ id: project.id }).first();
    const ok = await form(people.editor, `/admin/projects/${project.id}`, pageForm({ name: project.name, team: [String(people.field.id)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(ok.status, 303);
    assert.ok(await db('project_assignments').where({ project_id: project.id, user_id: people.field.id }).first());
  });
});

// Old bookmarks keep working: every removed screen answers 301 with its new
// address, for GET only, so a form posted to an old address is never forwarded.
describe('old addresses (brief 2.13)', () => {
  test('every removed Projects screen answers 301 to its new place, for any admin role', async () => {
    const project = await create(people.editor);
    const id = project.id;
    const consent = '00000000-0000-4000-8000-000000000001';
    const entry = '00000000-0000-4000-8000-000000000002';
    const cases = [
      ['/admin/projects/plans', '/admin/projects'],
      ['/admin/projects/progress', '/admin/projects'],
      ['/admin/projects/templates', '/admin/projects'],
      ['/admin/projects/templates/rules/4', '/admin/projects'],
      ['/admin/projects/checkins', '/admin/projects'],
      ['/admin/projects/checkins/9/skip', '/admin/projects'],
      [`/admin/projects/${id}/text`, `/admin/projects/${id}#basics`],
      [`/admin/projects/${id}/plan`, `/admin/projects/${id}#checkins`],
      [`/admin/projects/${id}/plan/rules/new`, `/admin/projects/${id}#checkins`],
      [`/admin/projects/${id}/team`, `/admin/projects/${id}#team`],
      [`/admin/projects/${id}/progress`, `/admin/projects/${id}#progress`],
      [`/admin/projects/${id}/stories`, `/admin/projects/${id}#stories`],
      ['/admin/projects/numbers', '/admin/projects/tags#indicators'],
      ['/admin/projects/numbers/3', '/admin/projects/indicators/3'],
      ['/admin/map', '/admin/website?page=projects'],
      ['/admin/entries', '/admin/projects/review'],
      [`/admin/entries?show=needs_changes&projectId=${id}`, `/admin/projects/review?status=sent_back&project=${id}`],
      ['/admin/entries?show=approved', '/admin/projects/review?status=approved'],
      [`/admin/entries/${entry}/needs-changes`, `/admin/entries/${entry}`],
      ['/admin/consent', '/admin/projects/stories'],
      ['/admin/consent/new', '/admin/projects/stories'],
      [`/admin/consent/${consent}/photos/x/unlink`, `/admin/consent/${consent}`],
    ];
    for (const who of [people.admin, people.viewer]) {
      for (const [from, to] of cases) {
        const res = await page(who, from);
        assert.equal(res.status, 301, `${from} answers 301`);
        assert.equal(res.headers.location, to, `${from} → ${to}`);
      }
    }
    // The pages that stayed are not redirected, and a word is never read as a project id.
    await page(people.viewer, `/admin/projects/${id}`).expect(200);
    await page(people.editor, '/admin/projects/new').expect(200);
    await page(people.viewer, '/admin/projects/review').expect(200);
    // GET only: a form posted to an old address is not sent anywhere.
    const posted = await form(people.editor, `/admin/projects/${id}/team`, {});
    assert.notEqual(posted.status, 301);
    // Visitors and field accounts get what they get for any admin page.
    assert.equal((await request.get('/admin/projects/plans')).status, 303);
    await page(people.field, '/admin/projects/plans').expect(403);
  });
});
