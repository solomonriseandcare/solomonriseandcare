// Admin → Projects & check-ins (§9.6) through its real pages: creating a project copies
// its type's plan and writes its check-ins, public locations are rounded and kept
// inside the Solomon Islands, status and date changes touch upcoming check-ins only,
// the field team, the public text's versions, the no-JavaScript confirmation step for
// plan edits, skipping with a reason, and who may do what.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { staffToday, createProjectRule } = await import('../../src/services/checkins.js');
const { setSetting } = await import('../../src/services/settings.js');

const people = {};
let refs;
let today;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

const daysFrom = (iso, n) => new Date(Date.parse(iso) + n * 86400e3).toISOString().slice(0, 10);

let nameSeq = 0;
function projectForm(overrides = {}) {
  nameSeq += 1;
  return {
    name: `Project ${process.pid}-${nameSeq}`,
    projectTypeId: refs.school.id,
    provinceId: refs.province.id,
    areaLabel: 'Auki area, Malaita',
    publicLat: '-8.7712',
    publicLon: '160.7049',
    status: 'active',
    startDate: daysFrom(today, -75),
    ...overrides,
  };
}

async function create(who, overrides) {
  const res = await form(who, '/admin/projects', projectForm(overrides));
  assert.equal(res.status, 303, `created (got ${res.status})`);
  const id = Number(/\/admin\/projects\/(\d+)\/plan/.exec(res.headers.location)[1]);
  return db('projects').where({ id }).first();
}

const checkinsOf = (projectId) =>
  db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', projectId).orderBy(['c.due_date', 'c.id']).select('c.id', 'c.due_date', 'r.name');

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    business: await db('project_types').where({ name: 'Small business' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

describe('creating a project', () => {
  test('copies its type’s check-in plan, writes its check-ins and rounds the public location', async () => {
    const project = await create(people.editor);
    assert.equal(project.public_lat, '-8.77');
    assert.equal(project.public_lon, '160.70');
    const rules = await db('project_checkin_rules').where({ project_id: project.id }).orderBy('sort_order').select('*');
    const templates = await db('checkin_template_rules').where({ project_type_id: refs.school.id }).orderBy('sort_order').select('*');
    assert.deepEqual(rules.map((r) => r.name), templates.map((t) => t.name));
    assert.ok(rules.every((r) => r.start_date === project.start_date && r.from_template_rule_id));
    const metrics = await db('project_checkin_rule_metrics').whereIn('rule_id', rules.map((r) => r.id)).count({ n: '*' }).first();
    assert.equal(Number(metrics.n), 1, 'the monthly check-in asks for attendance');
    const rows = await checkinsOf(project.id);
    // A new plan reaches back to the start (75 days ago: day 30 and day 60 are past).
    assert.ok(rows.some((c) => c.due_date < today), 'past check-ins of a new plan exist');
    assert.ok(rows.every((c) => c.due_date <= daysFrom(today, 60)));
    const audit = await db('audit_log').where({ action: 'project.create', entity_id: String(project.id) }).first();
    assert.equal(audit.actor_user_id, people.editor.id);
  });

  test('the same name twice gets two web addresses', async () => {
    const a = await create(people.editor, { name: 'Rainwater tanks' });
    const b = await create(people.editor, { name: 'Rainwater tanks' });
    assert.equal(a.slug, 'rainwater-tanks');
    assert.equal(b.slug, 'rainwater-tanks-2');
  });

  test('a small business gets a business profile with a first draft', async () => {
    const project = await create(people.admin, { projectTypeId: refs.business.id, name: 'Bakery' });
    const profile = await db('business_profiles').where({ project_id: project.id }).first();
    assert.ok(profile);
    const version = await db('business_profile_versions').where({ id: profile.draft_version_id }).first();
    assert.equal(version.name, 'Bakery');
    assert.equal(profile.published_version_id, null, 'not public until someone publishes it');
    const jobs = await db('focus_areas').where({ key: 'jobs' }).first();
    assert.equal(project.focus_area_id, jobs.id, 'focus comes from the type when none is chosen');
  });

  test('a location outside the Solomon Islands is refused with the §9.5 message', async () => {
    const res = await form(people.editor, '/admin/projects', projectForm({ publicLat: '-4.5' }));
    assert.equal(res.status, 422);
    assert.match(res.text, /Set a location inside the Solomon Islands\./);
    const half = await form(people.editor, '/admin/projects', projectForm({ publicLon: '' }));
    assert.equal(half.status, 422);
    assert.match(half.text, /Enter both latitude and longitude/);
  });

  test('viewers can look but not add', async () => {
    await page(people.viewer, '/admin/projects').expect(200);
    await page(people.viewer, '/admin/projects/new').expect(403);
    const res = await form(people.viewer, '/admin/projects', projectForm());
    assert.equal(res.status, 403);
    await page(people.field, '/admin/projects').expect(403);
  });
});

describe('changing a project', () => {
  test('pausing removes upcoming check-ins without an update; active again brings back future ones only', async () => {
    const project = await create(people.editor);
    const before = await checkinsOf(project.id);
    const past = before.filter((c) => c.due_date <= today);
    const details = await page(people.editor, `/admin/projects/${project.id}`).expect(200);
    const expectedUpdatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(details.text)[1];
    const body = { ...projectForm({ name: project.name }), startDate: project.start_date, expectedUpdatedAt };

    let res = await form(people.editor, `/admin/projects/${project.id}`, { ...body, status: 'paused' });
    assert.equal(res.status, 303);
    const paused = await checkinsOf(project.id);
    assert.deepEqual(paused, past, 'only past check-ins remain while paused');

    const fresh = await db('projects').where({ id: project.id }).first();
    res = await form(people.editor, `/admin/projects/${project.id}`, { ...body, status: 'active', expectedUpdatedAt: fresh.updated_at.toISOString() });
    assert.equal(res.status, 303);
    const again = await checkinsOf(project.id);
    assert.deepEqual(again.filter((c) => c.due_date <= today), past, 'the past is unchanged');
    assert.deepEqual(
      again.filter((c) => c.due_date > today).map((c) => c.due_date),
      before.filter((c) => c.due_date > today).map((c) => c.due_date),
      'the same upcoming dates come back',
    );
  });

  test('moving the start date moves a one-time check-in nobody has sent, keeping its id', async () => {
    const project = await create(people.editor);
    const { rule } = await createProjectRule(project.id, { name: 'Site visit', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 80 }, { user: { id: people.admin.id } });
    const visit = await db('checkins').where({ rule_id: rule.id }).first();
    assert.equal(visit.due_date, daysFrom(today, 5));
    const details = await page(people.editor, `/admin/projects/${project.id}`).expect(200);
    const expectedUpdatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(details.text)[1];
    const res = await form(people.editor, `/admin/projects/${project.id}`, { ...projectForm({ name: project.name }), startDate: daysFrom(today, -65), expectedUpdatedAt });
    assert.equal(res.status, 303);
    assert.deepEqual(await db('checkins').where({ rule_id: rule.id }).select('id', 'due_date'), [{ id: visit.id, due_date: daysFrom(today, 15) }]);
  });

  test('a stale form is refused instead of undoing someone else’s change', async () => {
    const project = await create(people.editor);
    const res = await form(people.editor, `/admin/projects/${project.id}`, {
      ...projectForm({ name: 'Renamed' }),
      startDate: project.start_date,
      expectedUpdatedAt: '2001-01-01T00:00:00.000Z',
    });
    assert.equal(res.status, 422);
    assert.match(res.text, /Someone else changed this project/);
    assert.notEqual((await db('projects').where({ id: project.id }).first()).name, 'Renamed');
  });

  test('viewers see the details read-only', async () => {
    const project = await create(people.editor);
    const res = await page(people.viewer, `/admin/projects/${project.id}`).expect(200);
    assert.doesNotMatch(res.text, /name="expectedUpdatedAt"/);
    assert.match(res.text, /Auki area, Malaita/);
    await form(people.viewer, `/admin/projects/${project.id}`, projectForm()).expect(403);
  });

  test('the list filters by status', async () => {
    const project = await create(people.editor, { status: 'planned', name: `Planned ${process.pid}` });
    const res = await page(people.viewer, '/admin/projects?status=planned').expect(200);
    assert.match(res.text, new RegExp(`Planned ${process.pid}`));
    const active = await page(people.viewer, '/admin/projects?status=active').expect(200);
    assert.doesNotMatch(active.text, new RegExp(`Planned ${process.pid}`));
    assert.equal((await checkinsOf(project.id)).length, 0, 'a planned project has no check-ins yet');
  });
});

describe('field team', () => {
  test('field staff can be added and removed; other accounts cannot be added', async () => {
    const project = await create(people.editor);
    let res = await form(people.editor, `/admin/projects/${project.id}/team`, { userId: String(people.field.id) });
    assert.equal(res.status, 303);
    assert.ok(await db('project_assignments').where({ project_id: project.id, user_id: people.field.id }).first());
    assert.ok(await db('audit_log').where({ action: 'project.assign', entity_id: String(project.id) }).first());

    res = await form(people.editor, `/admin/projects/${project.id}/team`, { userId: String(people.viewer.id) });
    assert.equal(res.status, 303);
    assert.equal(await db('project_assignments').where({ project_id: project.id, user_id: people.viewer.id }).first(), undefined);

    const listed = await page(people.editor, `/admin/projects/${project.id}/team`).expect(200);
    assert.match(listed.text, /Only people who can use the field app can join a field team/);

    res = await form(people.editor, `/admin/projects/${project.id}/team/${people.field.id}/remove`, {});
    assert.equal(res.status, 303);
    assert.equal(await db('project_assignments').where({ project_id: project.id, user_id: people.field.id }).first(), undefined);
    assert.ok(await db('audit_log').where({ action: 'project.unassign', entity_id: String(project.id) }).first());
  });
});

describe('public text', () => {
  test('save draft, publish, and restore an earlier version', async () => {
    const project = await create(people.editor);
    const textPage = async () => page(people.editor, `/admin/projects/${project.id}/text`).expect(200);
    const stamp = async () => /name="expectedUpdatedAt" value="([^"]+)"/.exec((await textPage()).text)[1];

    let res = await form(people.editor, `/admin/projects/${project.id}/text`, { summary: 'First words', goals: '', action: 'save', expectedUpdatedAt: await stamp() });
    assert.equal(res.status, 303);
    let row = await db('projects').where({ id: project.id }).first();
    assert.ok(row.draft_version_id);
    assert.equal(row.published_version_id, null);

    res = await form(people.editor, `/admin/projects/${project.id}/text`, { summary: 'Second words', goals: 'Clean water', action: 'publish', expectedUpdatedAt: await stamp() });
    assert.equal(res.status, 303);
    row = await db('projects').where({ id: project.id }).first();
    const live = await db('project_versions').where({ id: row.published_version_id }).first();
    assert.equal(live.summary, 'Second words');
    assert.ok(await db('audit_log').where({ action: 'project.publish', entity_id: String(project.id) }).first());

    const first = await db('project_versions').where({ project_id: project.id, version_no: 1 }).first();
    res = await form(people.editor, `/admin/projects/${project.id}/text/restore/${first.id}`, {});
    assert.equal(res.status, 303);
    row = await db('projects').where({ id: project.id }).first();
    const draft = await db('project_versions').where({ id: row.draft_version_id }).first();
    assert.equal(draft.summary, 'First words');
    assert.equal(row.published_version_id, live.id, 'restoring does not change the website until published');
    const listed = await textPage();
    assert.match(listed.text, /See earlier versions/);
  });

  test('with approval required, an editor’s Publish sends the text for approval', async () => {
    const project = await create(people.editor);
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    try {
      const textPage = await page(people.editor, `/admin/projects/${project.id}/text`).expect(200);
      assert.match(textPage.text, />Send for approval</);
      const res = await form(people.editor, `/admin/projects/${project.id}/text`, { summary: 'Needs approval', action: 'publish' });
      assert.equal(res.status, 303);
      const row = await db('projects').where({ id: project.id }).first();
      assert.equal(row.published_version_id, null);
      assert.ok(row.approval_requested_at);
      assert.equal(row.approval_requested_by, people.editor.id);
      // Showing the project publicly is publishing too, so the editor cannot tick it now.
      const refused = await form(people.editor, '/admin/projects', projectForm({ isPublished: 'on' }));
      assert.equal(refused.status, 422);
      assert.match(refused.text, /only an admin can show a project on the website/);
    } finally {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
    }
  });
});

describe('check-in plan screens without JavaScript', () => {
  test('an edit that moves check-ins asks first, then saves the confirmed change', async () => {
    const project = await create(people.editor);
    const rule = await db('project_checkin_rules').where({ project_id: project.id, name: 'Monthly check-in' }).first();
    const editPage = await page(people.editor, `/admin/projects/${project.id}/plan/rules/${rule.id}`).expect(200);
    assert.match(editPage.text, /Checks in monthly with a photo and attendance\./, 'the preview is drawn by the server too');
    assert.match(editPage.text, /data-interval-label>Every how many months</, 'the “every N” box names its unit');
    const attendance = (await db('metric_definitions').where({ key: 'attendance' }).first()).id;
    const body = {
      name: 'Monthly check-in',
      entryType: 'visit',
      schedule: 'weekly',
      intervalCount: '1',
      firstDueOffsetDays: '30',
      endDate: '',
      photosRequired: '1',
      metricIds: String(attendance),
      dueWindowDays: '7',
      weight: '1',
    };
    const ask = await form(people.editor, `/admin/projects/${project.id}/plan/rules/${rule.id}`, body);
    assert.equal(ask.status, 200);
    assert.match(ask.text, /Save the changes to “Monthly check-in”\?/);
    assert.match(ask.text, /This changes \d+ upcoming check-ins?\. Past check-ins stay as they were\./);
    assert.equal((await db('project_checkin_rules').where({ id: rule.id }).first()).schedule, 'monthly', 'nothing saved yet');

    const signature = /name="confirmImpact" value="([^"]+)"/.exec(ask.text)[1];
    const saved = await form(people.editor, `/admin/projects/${project.id}/plan/rules/${rule.id}`, { ...body, confirmImpact: signature });
    assert.equal(saved.status, 303);
    assert.equal((await db('project_checkin_rules').where({ id: rule.id }).first()).schedule, 'weekly');

    // A confirmation for a different effect does not count.
    const stale = await form(people.editor, `/admin/projects/${project.id}/plan/rules/${rule.id}`, { ...body, schedule: 'monthly', confirmImpact: signature });
    assert.equal(stale.status, 200);
    assert.match(stale.text, /Save the changes/);
  });

  test('skipping needs a reason; the plan page shows the skip', async () => {
    const project = await create(people.editor);
    const target = await db('v_checkins').where({ project_id: project.id }).whereIn('state', ['overdue', 'due', 'upcoming']).orderBy('due_date').first();
    const back = `/admin/projects/${project.id}/plan`;
    await page(people.editor, `/admin/projects/checkins/${target.id}/skip?back=${encodeURIComponent(back)}`).expect(200);
    const missing = await form(people.editor, `/admin/projects/checkins/${target.id}/skip`, { reason: '', back });
    assert.equal(missing.status, 422);
    const done = await form(people.editor, `/admin/projects/checkins/${target.id}/skip`, { reason: 'School holiday', back: 'https://evil.example/' });
    assert.equal(done.status, 303);
    assert.equal(done.headers.location, back, 'an outside address is never followed');
    assert.equal((await db('v_checkins').where({ id: target.id }).first()).state, 'skipped');
    const plan = await page(people.viewer, back).expect(200);
    assert.match(plan.text, /Reason: School holiday/);
    await form(people.viewer, `/admin/projects/checkins/${target.id}/unskip`, { back }).expect(403);
  });

  test('an edit keeps the past as it was; the plan shows those check-ins as from an earlier version', async () => {
    const project = await create(people.editor);
    const rule = await db('project_checkin_rules').where({ project_id: project.id, name: 'Monthly check-in' }).first();
    const past = await db('v_checkins').where({ rule_id: rule.id }).where('due_date', '<=', today).orderBy('due_date').select('id', 'state', 'photos_required');
    assert.ok(past.some((c) => c.state === 'overdue'), 'a project that started 75 days ago has missed check-ins');
    const res = await request
      .patch(`/api/admin/checkin-rules/${rule.id}`)
      .set('Cookie', people.editor.cookie)
      .set('X-CSRF-Token', people.editor.csrf)
      .send({ photosRequired: 3 })
      .expect(200);
    assert.match(res.body.impact.summary, /Past check-ins stay as they were\.$/);
    assert.deepEqual(await db('v_checkins').whereIn('id', past.map((c) => c.id)).orderBy('due_date').select('id', 'state', 'photos_required'), past);
    const plan = await page(people.viewer, `/admin/projects/${project.id}/plan`).expect(200);
    assert.match(plan.text, /From an earlier version of the plan/);
    assert.match(plan.text, /Checks in monthly with 3 photos and attendance\./);
  });

  test('removing a check-in keeps its past; only an admin is offered removing what nobody sent', async () => {
    const project = await create(people.editor);
    const rule = await db('project_checkin_rules').where({ project_id: project.id, name: 'Monthly check-in' }).first();
    const url = `/admin/projects/${project.id}/plan/rules/${rule.id}/delete`;
    const editorPage = await page(people.editor, url).expect(200);
    assert.match(editorPage.text, /Past check-ins stay as they were\./);
    assert.doesNotMatch(editorPage.text, /name="removePast"/);
    const adminPage = await page(people.admin, url).expect(200);
    assert.match(adminPage.text, /name="removePast"/);
    assert.match(adminPage.text, /Also remove the \d+ past check-ins? field staff never sent/);

    const pastIds = await db('checkins').where({ rule_id: rule.id }).where('due_date', '<=', today).pluck('id');
    assert.ok(pastIds.length >= 2);
    // An editor ticking the box anyway gets the ordinary removal.
    assert.equal((await form(people.editor, url, { removePast: 'on' })).status, 303);
    assert.equal(Number((await db('checkins').whereIn('id', pastIds).count({ n: '*' }).first()).n), pastIds.length);
    assert.equal((await db('project_checkin_rules').where({ id: rule.id }).first()).is_active, false);

    const other = await create(people.editor);
    const mistake = await db('project_checkin_rules').where({ project_id: other.id, name: 'Monthly check-in' }).first();
    const res = await form(people.admin, `/admin/projects/${other.id}/plan/rules/${mistake.id}/delete`, { removePast: 'on' });
    assert.equal(res.status, 303);
    assert.equal(await db('project_checkin_rules').where({ id: mistake.id }).first(), undefined, 'nothing left, so the rule is gone');
    assert.ok(await db('audit_log').where({ action: 'checkin_rule.delete_with_history', entity_id: String(mistake.id) }).first());
  });

  test('templates, the cross-project list and the confirmation pages render', async () => {
    const project = await create(people.editor);
    const templates = await page(people.viewer, '/admin/projects/templates').expect(200);
    for (const name of ['School / education', 'Water well or tank', 'Housing repair', 'Small business', 'Other']) assert.ok(templates.text.includes(name), name);
    assert.match(templates.text, /Checks in monthly with a photo and attendance\./);
    const list = await page(people.viewer, '/admin/projects/checkins').expect(200);
    assert.match(list.text, /Upcoming and overdue check-ins/);
    const apply = await page(people.editor, `/admin/projects/${project.id}/plan/apply-template`).expect(200);
    assert.match(apply.text, /This replaces the plan’s 2 check-ins with the 2 check-ins of the “School \/ education” template\./);
    const progress = await page(people.viewer, `/admin/projects/${project.id}/progress`).expect(200);
    assert.match(progress.text, /<progress max="100" value="\d+"/);
  });
});
