// The final polish's SQL behaviour (FINAL_POLISH_PROMPT.md D7, D8, D10), tested in SQL:
//   * "Show example projects on the website" (srca_show_example_projects()): example
//     projects' rows appear in the project-level views while it is on, never in the
//     organisation-wide totals (v_public_results, the pillar views) either way, and
//     nowhere while it is off; example rows never move a real figure's period or max.
//   * the live-project rule: a draft's or a deleted project's approved figures leave the
//     public numbers and its public progress, and come back on Restore.
//   * the self-approval trigger: an admin may approve an entry they sent; nobody else,
//     checked only at the approval transition.
// Page and pin assertions belong to the web and examples lanes (R56, R39).

// Why test the views directly: the public pages, the map and the API all read numbers
// from SQL views (v_public_results, v_project_results, v_project_progress,
// v_media_public_usable...). If a view lets a draft, a deleted project or an example
// row through, every page that reads it is wrong at once, so the rules live in the
// views and are tested there.
//
// Set-up: useTestDb() alone (no app). One superuser connection (`su`) runs plain SQL,
// closed through registerTeardown before the database is dropped. The before() hook
// makes two real projects, one example project and several metrics, with entries
// whose numbers make leaks obvious: the example project's values are far larger
// (5000 against 100 and 20), so any leak changes a total visibly. Settings are written
// straight into the settings table, as the views read them.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';

const { name, adminUrl } = await useTestDb();
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const su = new pg.Client({ connectionString: target.toString() });
await su.connect();
registerTeardown(() => su.end());
const q = async (sql, params) => (await su.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];

const fx = {};
const uniq = () => randomUUID().slice(0, 8);

async function setting(key, value) {
  await q(`insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
}

async function user(roleKey) {
  const { id } = await one(`insert into users (email, status) values ($1, 'invited') returning id`, [`u-${uniq()}@example.org`]);
  if (roleKey) await q(`insert into user_roles (user_id, role_id) select $1, id from roles where key = $2`, [id, roleKey]);
  return Number(id);
}

async function metric(key, { aggregation = 'sum', period = 'all_time', isExample = false, pillar = null } = {}) {
  const { id } = await one(
    `insert into metric_definitions (key, unit, value_type, aggregation, period, is_public, approved_at, is_example, pillar_id)
     values ($1, 'things', 'integer', $2, $3, true, now(), $4, (select id from pillars where key = $5)) returning id`,
    [key, aggregation, period, isExample, pillar],
  );
  const v = await one(`insert into metric_definition_versions (metric_definition_id, version_no, label, definition_text) values ($1, 1, $2, '') returning id`, [id, `Label ${key}`]);
  await q(`update metric_definitions set published_version_id = $2, draft_version_id = $2 where id = $1`, [id, v.id]);
  return Number(id);
}

async function project({ isExample = false, isPublished = true } = {}) {
  const slug = `fp-${uniq()}`;
  const { id } = await one(
    `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, status, start_date, is_example, is_published, published_at)
     select $1, $1, t.id, f.id, (select id from provinces order by id limit 1), 'Area', 'active', '2025-01-01', $2, $3, case when $3 then now() end
       from project_types t, focus_areas f where f.key = 'water' order by t.id limit 1
     returning id`,
    [slug, isExample, isPublished],
  );
  return Number(id);
}

async function entry(projectId, values, { visitDate = '2026-06-01', isExample = false, status = 'approved' } = {}) {
  const id = randomUUID();
  await q(
    `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, reviewed_by, reviewed_at, client_app_version, is_example)
     values ($1, $2, 'visit', $3, now(), $4, 'skipped', $5, $6, now(), 'test', $7)`,
    [id, projectId, fx.worker, visitDate, status, fx.reviewer, isExample],
  );
  for (const [metricId, value] of values) await q(`insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, $3)`, [id, metricId, value]);
  return id;
}

// Readers for the three views most tests check: the organisation-wide figure, one
// project's figure, and a project's public progress (approved entries and last visit).
const result = async (metricId) => one(`select value::float as value, as_of_date, source_report_count, is_example from v_public_results where metric_definition_id = $1`, [metricId]);
const projectResult = async (projectId, metricId) =>
  one(`select value::float as value, is_example from v_project_results where project_id = $1 and metric_definition_id = $2`, [projectId, metricId]);
const progress = async (projectId) => one(`select public_approved_report_count, public_last_approved_visit_date from v_project_progress where project_id = $1`, [projectId]);

before(async () => {
  await setting('show_example_data', false); // production's value (DECISIONS §85)
  await setting('show_example_projects', false);
  fx.worker = await user('field');
  fx.reviewer = await user('admin');
  fx.real = await project();
  fx.real2 = await project();
  fx.example = await project({ isExample: true });
  fx.sum = await metric(`fp_sum_${uniq()}`);
  fx.max = await metric(`fp_max_${uniq()}`, { aggregation: 'max' });
  fx.monthly = await metric(`fp_month_${uniq()}`, { aggregation: 'sum', period: 'month' });
  fx.exampleMetric = await metric(`fp_example_${uniq()}`, { isExample: true });
  fx.pillarSum = await metric(`fp_pillar_${uniq()}`);
  await entry(fx.real, [[fx.sum, 100], [fx.max, 7], [fx.monthly, 5], [fx.pillarSum, 3]], { visitDate: '2026-05-10' });
  await entry(fx.real2, [[fx.sum, 20]], { visitDate: '2026-05-12' });
  // The example project: bigger numbers, a newer month, its own example metric.
  fx.exampleEntry = await entry(fx.example, [[fx.sum, 5000], [fx.max, 900], [fx.monthly, 50], [fx.exampleMetric, 12], [fx.pillarSum, 40]], { visitDate: '2026-09-20', isExample: true });
  // An example photo of the example project's entry, usable in every other way.
  fx.examplePhoto = (
    await one(
      `insert into media (kind, mime_type, width, height, byte_size, sha256, people_in_photo, review_status, is_example, report_id)
       values ('field_photo', 'image/jpeg', 10, 10, 100, $1, 'none', 'approved', true, $2) returning id`,
      [randomUUID().replace(/-/g, '').padEnd(64, '0'), fx.exampleEntry],
    )
  ).id;
});

// The setting must be a real JSON boolean; anything else reads as off, so a typo can
// never switch example projects onto the live site.
describe('srca_show_example_projects()', () => {
  test('false when the row is missing or not a boolean, else its value', async () => {
    await q(`delete from settings where key = 'show_example_projects'`);
    assert.equal((await one(`select srca_show_example_projects() as v`)).v, false);
    await setting('show_example_projects', 'true');
    assert.equal((await one(`select srca_show_example_projects() as v`)).v, false, 'a string is not a boolean');
    await setting('show_example_projects', true);
    assert.equal((await one(`select srca_show_example_projects() as v`)).v, true);
    await setting('show_example_projects', false);
  });

  test('both app roles may call it', async () => {
    const rows = await q(`select has_function_privilege('srca_app', 'srca_show_example_projects()', 'EXECUTE') as app,
                                 has_function_privilege('srca_readonly', 'srca_show_example_projects()', 'EXECUTE') as ro`);
    assert.deepEqual(rows[0], { app: true, ro: true });
  });
});

// With the switch on, an example project may show on its own page (with its badge);
// organisation-wide totals stay real-only either way. Only show_example_data, the local
// demo setting, lets example rows into the totals.
describe('example projects (D7)', () => {
  test('switch off: no example row anywhere public', async () => {
    await setting('show_example_projects', false);
    assert.equal((await q(`select 1 from v_public_metric_entries where project_id = $1`, [fx.example])).length, 0);
    assert.equal(await projectResult(fx.example, fx.sum), undefined);
    assert.equal((await progress(fx.example)).public_approved_report_count, 0);
    assert.equal((await q(`select 1 from v_media_public_usable where media_id = $1`, [fx.examplePhoto])).length, 0);
    assert.equal((await q(`select 1 from v_public_metrics where id = $1`, [fx.exampleMetric])).length, 0);
    assert.equal((await result(fx.sum)).value, 120);
  });

  test('switch on: the example project shows on project-level views, with its badge', async () => {
    await setting('show_example_projects', true);
    const own = await projectResult(fx.example, fx.sum);
    assert.deepEqual(own, { value: 5000, is_example: true });
    assert.equal((await progress(fx.example)).public_approved_report_count, 1);
    assert.equal((await q(`select 1 from v_media_public_usable where media_id = $1`, [fx.examplePhoto])).length, 1);
    assert.equal((await q(`select media_id from v_project_latest_photo where project_id = $1`, [fx.example]))[0]?.media_id, fx.examplePhoto);
    assert.equal((await q(`select 1 from v_public_metrics where id = $1`, [fx.exampleMetric])).length, 1, 'its example indicator is defined for its page');
    assert.deepEqual(await projectResult(fx.example, fx.exampleMetric), { value: 12, is_example: true });
    // A real project's own figure is untouched.
    assert.deepEqual(await projectResult(fx.real, fx.sum), { value: 100, is_example: false });
    await setting('show_example_projects', false);
  });

  test('switch on: the totals and headline figures stay real-only (sum, max, period window, example indicators)', async () => {
    const before = { sum: await result(fx.sum), max: await result(fx.max), monthly: await result(fx.monthly) };
    await setting('show_example_projects', true);
    const sum = await result(fx.sum);
    assert.deepEqual(sum, before.sum, 'the sum leaves the example project out');
    assert.equal(sum.value, 120);
    assert.equal(sum.is_example, false);
    assert.equal((await result(fx.max)).value, 7, 'the example project’s higher value is not the max');
    const monthly = await result(fx.monthly);
    assert.equal(monthly.value, 5, 'the example project’s newer month does not move the window');
    assert.equal(String(monthly.as_of_date.toISOString().slice(0, 10)), '2026-05-10');
    assert.equal(await result(fx.exampleMetric), undefined, 'an example indicator is not an organisation-wide figure');
    const counted = await q(`select project_id from v_public_metric_entries where metric_definition_id = $1 and counts_in_public_result order by project_id`, [fx.sum]);
    assert.deepEqual(counted.map((r) => Number(r.project_id)).sort(), [fx.real, fx.real2].sort());
    // Pillar figures (a metric with no pillar, split by the projects' pillar) too.
    const pillar = await q(`select value::float as value, is_example from v_pillar_results where metric_definition_id = $1`, [fx.pillarSum]);
    assert.deepEqual(pillar, [{ value: 3, is_example: false }]);
    const pillarEntries = await q(`select project_id from v_pillar_metric_entries where metric_definition_id = $1`, [fx.pillarSum]);
    assert.deepEqual(pillarEntries.map((r) => Number(r.project_id)), [fx.real]);
    await setting('show_example_projects', false);
  });

  test('show_example_data on (local demo) still shows everything, as before', async () => {
    await setting('show_example_data', true);
    assert.equal((await result(fx.sum)).value, 5120);
    assert.equal((await result(fx.sum)).is_example, true);
    assert.equal((await result(fx.max)).value, 900);
    assert.ok(await result(fx.exampleMetric));
    await setting('show_example_data', false);
  });
});

// A draft or a Recently deleted project contributes nothing to public figures, progress
// or goals, while staff views still see its entries; Restore brings it all back. The
// CHECK constraints stop such a project from ever being marked published.
describe('the live-project rule (D8)', () => {
  test('a deleted project’s approved figures leave the public numbers and come back on Restore', async () => {
    assert.equal((await result(fx.sum)).value, 120);
    await q(`update projects set is_published = false, deleted_at = now() where id = $1`, [fx.real2]);
    assert.equal((await result(fx.sum)).value, 100);
    assert.equal(await projectResult(fx.real2, fx.sum), undefined);
    const p = await progress(fx.real2);
    assert.deepEqual(p, { public_approved_report_count: 0, public_last_approved_visit_date: null });
    const staff = await one(`select approved_report_count from v_project_progress where project_id = $1`, [fx.real2]);
    assert.equal(staff.approved_report_count, 1, 'staff still see the entry');
    await q(`update projects set deleted_at = null, is_published = true where id = $1`, [fx.real2]);
    assert.equal((await result(fx.sum)).value, 120);
    assert.equal((await progress(fx.real2)).public_approved_report_count, 1);
  });

  test('a draft’s figures never count', async () => {
    const draft = await project({ isPublished: false });
    await q(`update projects set is_draft = true where id = $1`, [draft]);
    await entry(draft, [[fx.sum, 7]]);
    assert.equal((await result(fx.sum)).value, 120);
    await q(`update projects set is_draft = false where id = $1`, [draft]);
    assert.equal((await result(fx.sum)).value, 127, 'Add project: an unpublished live project counts, as today');
    await q(`delete from field_metric_values where report_id in (select id from field_reports where project_id = $1)`, [draft]);
  });

  test('a goal reading only for a live project', async () => {
    const p = await project();
    await q(`update projects set progress_mode = 'goal', goal_metric_id = $2, goal_target = 10 where id = $1`, [p, fx.sum]);
    await entry(p, [[fx.sum, 4]]);
    const live = await one(`select public_goal_shown, public_goal_total::float as t from v_project_goal_progress where project_id = $1`, [p]);
    assert.deepEqual(live, { public_goal_shown: true, t: 4 });
    await q(`update projects set is_published = false, deleted_at = now() where id = $1`, [p]);
    const gone = await one(`select public_goal_shown, public_goal_total, goal_total::float as staff from v_project_goal_progress where project_id = $1`, [p]);
    assert.deepEqual(gone, { public_goal_shown: false, public_goal_total: null, staff: 4 });
    await q(`delete from field_metric_values where report_id in (select id from field_reports where project_id = $1)`, [p]);
  });

  test('the CHECKs: a draft or a deleted project is never published', async () => {
    const p = await project({ isPublished: false });
    await assert.rejects(q(`update projects set is_draft = true, is_published = true, published_at = now() where id = $1`, [p]), (e) => e.constraint === 'projects_draft_not_published');
    await assert.rejects(q(`update projects set deleted_at = now(), is_published = true, published_at = now() where id = $1`, [p]), (e) => e.constraint === 'projects_deleted_not_published');
  });
});

// The rule is a database trigger, so it holds whatever path writes the row (a screen,
// the Data screen, a script). It fires only when an approval is newly made, so an old
// self-approval stays editable after its admin loses the role.
describe('self-approval: admins only (D10, R20)', () => {
  /** Run as the app's role in a transaction that is rolled back. */
  async function asApp(fn) {
    await su.query('begin');
    try {
      await su.query('set local role srca_app');
      return { ok: true, value: await fn() };
    } catch (err) {
      return { ok: false, code: err.code, constraint: err.constraint, message: err.message };
    } finally {
      await su.query('rollback');
    }
  }
  const insertOwn = (submitter, status = 'pending_review', reviewer = null) =>
    q(
      `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, reviewed_by, reviewed_at, client_app_version)
       values ($1, 'visit', $2, now(), current_date, 'skipped', $3, $4, case when $4::bigint is null then null else now() end, 'test') returning id`,
      [fx.real, submitter, status, reviewer],
    );

  test('the old CHECK is gone and the trigger is in place', async () => {
    assert.equal((await q(`select 1 from pg_constraint where conname = 'field_reports_no_self_approval'`)).length, 0);
    const [t] = await q(`select pg_get_triggerdef(oid) as def from pg_trigger where tgname = 'field_reports_self_approval_admin_only'`);
    assert.match(t.def, /BEFORE INSERT OR UPDATE OF status, reviewed_by ON public\.field_reports/);
  });

  test('someone without the admin role cannot approve their own entry (update or insert): 23514 with the constraint name', async () => {
    const editor = await user('editor');
    const res = await asApp(async () => {
      const [{ id }] = await insertOwn(editor);
      await q(`update field_reports set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`, [id, editor]);
    });
    assert.deepEqual([res.ok, res.code, res.constraint], [false, '23514', 'field_reports_self_approval_admin_only']);
    const ins = await asApp(() => insertOwn(editor, 'approved', editor));
    assert.deepEqual([ins.ok, ins.code, ins.constraint], [false, '23514', 'field_reports_self_approval_admin_only']);
    const field = await user('field');
    const f = await asApp(() => insertOwn(field, 'approved', field));
    assert.equal(f.code, '23514');
  });

  test('an admin may approve their own entry; anyone may approve someone else’s', async () => {
    const admin = await user('admin');
    const res = await asApp(async () => {
      const [{ id }] = await insertOwn(admin);
      await q(`update field_reports set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`, [id, admin]);
      return (await q(`select status from field_reports where id = $1`, [id]))[0].status;
    });
    assert.deepEqual(res, { ok: true, value: 'approved' });
    const other = await user('editor');
    const ok = await asApp(() => insertOwn(fx.worker, 'approved', other));
    assert.equal(ok.ok, true, ok.message);
  });

  test('a self-approved row whose admin later lost the role can still be updated; a new self-approval by them is refused', async () => {
    const admin = await user('admin');
    const [{ id }] = await insertOwn(admin);
    await q(`update field_reports set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`, [id, admin]);
    await q(`delete from user_roles where user_id = $1`, [admin]);
    await q(`insert into user_roles (user_id, role_id) select $1, id from roles where key = 'editor'`, [admin]);
    const unrelated = await asApp(() => q(`update field_reports set note = 'Staff edit', version = version + 1 where id = $1`, [id]));
    assert.equal(unrelated.ok, true, unrelated.message);
    const sameStatus = await asApp(() => q(`update field_reports set status = 'approved', reviewed_by = $2 where id = $1`, [id, admin]));
    assert.equal(sameStatus.ok, true, `rewriting the same approval is not a new one: ${sameStatus.message}`);
    const fresh = await asApp(async () => {
      const [{ id: id2 }] = await insertOwn(admin);
      await q(`update field_reports set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`, [id2, admin]);
    });
    assert.deepEqual([fresh.ok, fresh.code], [false, '23514']);
    // Moving an approved row's reviewer to its submitter is a new self-approval.
    const other = await user('admin');
    const [{ id: id3 }] = await insertOwn(admin, 'approved', other);
    const moved = await asApp(() => q(`update field_reports set reviewed_by = $2 where id = $1`, [id3, admin]));
    assert.deepEqual([moved.ok, moved.code], [false, '23514']);
  });
});
