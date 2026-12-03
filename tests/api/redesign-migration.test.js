// db/migrations/2026-12-02-admin-field-redesign.sql (and 2026-12-02-team-inbox.sql, then
// 2026-12-03-users-last-seen-updated-at.sql) on a
// database put back into the state before them (MASTER_PLAN §4.6.2): the example build
// (seed-demo.sql) with the new lists emptied, the old CHECKs back, a sent-back entry with
// no reason, the old settings and some awkward CRM rows. The migration runs as psql
// would run it (the whole file, its own BEGIN/COMMIT, as srca_owner), then again, and
// the second run must change nothing. Also srca_crm_merge, which only the migration
// defines and the Inquiries area calls (the critique's I-7), run as srca_app.
// What the migration does to a database built from the commit before it is recorded in
// infra/DB_INIT.md, "How this was tested".
//
// Set-up: useTestDb with the demo seed, and no app at all. The test talks to its own
// database through one superuser pg client, because it must undo schema changes
// (drop constraints and triggers) to rebuild the "before" state, which the app role
// may not do. Migration files are read from db/migrations and sent whole with
// su.query, as psql -f would send them. Why it matters: production is upgraded by
// running these exact files once by hand, so they must be correct on real old data and
// safe to run twice. Groups: what the migration does (indicators, the sent-back
// placeholder, CHECKs, settings, CRM email and phone lists, the public map point, the
// last-seen trigger, the goal view, a second run, the team inbox file), then the
// srca_crm_merge function as the app role sees it.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { DB_DIR } from '../../scripts/lib/dbsetup.mjs';

const FILE = readFileSync(path.join(DB_DIR, 'migrations', '2026-12-02-admin-field-redesign.sql'), 'utf8');
const INBOX = readFileSync(path.join(DB_DIR, 'migrations', '2026-12-02-team-inbox.sql'), 'utf8');
const LAST_SEEN = readFileSync(path.join(DB_DIR, 'migrations', '2026-12-03-users-last-seen-updated-at.sql'), 'utf8');
const PLACEHOLDER = 'Sent back before a reason was required. Ask the office what to change.';

const { name, adminUrl } = await useTestDb({ files: ['seed-demo.sql'] });
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const su = new pg.Client({ connectionString: target.toString() });
await su.connect();
registerTeardown(() => su.end());
// q() runs SQL as the superuser; digits() keeps only the digits of a phone number,
// which is how the migration decides two numbers are the same.
const q = async (sql, params) => (await su.query(sql, params)).rows;
const digits = (s) => String(s ?? '').replace(/[^0-9]/g, '');

/** Run `sql` as `role` in a transaction that is always rolled back; returns the result or the error. */
async function asRole(role, fn) {
  await su.query('begin');
  try {
    await su.query(`set local role ${role}`);
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, code: err.code, message: err.message };
  } finally {
    await su.query('rollback');
  }
}

// Ids made in preMigrationState, read by later tests.
const fx = {};

// ---------------------------------------------------------------------------------
// The state before the migration

// Rebuilds the database as production looked before the redesign: the new lists
// emptied, the old CHECKs and trigger restored, the old settings values, plus the
// awkward rows the migration must cope with (sent-back entries without a reason,
// messy phone numbers, an over-long email, a project made by the loader script).
async function preMigrationState() {
  await q(`
    truncate project_indicators, crm_contact_emails, crm_contact_phones;
    update projects set progress_mode = 'ongoing', goal_metric_id = null, goal_target = null, goal_date = null;
    alter table field_reports drop constraint field_reports_needs_changes_has_comment;
    alter table field_reports drop constraint field_reports_entry_type_check;
    alter table field_reports add constraint field_reports_entry_type_check
      check (entry_type in ('visit', 'people_served', 'business_metrics', 'story'));
    alter table field_reports drop constraint field_reports_about_name_only_stories;
    alter table media drop constraint media_help_pictures_private;
    alter table media drop constraint media_kind_check;
    alter table media add constraint media_kind_check check (kind in ('field_photo', 'site_image', 'document'));
    alter table crm_contacts add constraint crm_contacts_needs_email_or_phone check (email is not null or phone is not null);
    drop trigger projects_public_point on projects;
    drop trigger users_set_updated_at on users;
    create trigger users_set_updated_at before update on users for each row
      when (old.* is distinct from new.*) execute function set_updated_at();
    update settings set value = '"America/Denver"' where key = 'staff_time_zone';
    update settings set value = 'true' where key in ('show_example_data', 'require_publish_approval');
    update settings set value = '[1, 2, 3]' where key = 'business_days';
    update settings set value = 'null' where key = 'notification_email';
    delete from settings where key in ('email_signature', 'email_signature_logo');
  `);

  // Two entries sent back without a usable reason (the CHECK the migration adds rejects both).
  const [report] = await q(`select id, project_id, submitted_by from field_reports where status = 'approved' order by id limit 2`);
  const bad = await q(
    `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, review_comment, client_app_version)
     values ($1, 'visit', $2, now(), current_date, 'skipped', 'needs_changes', null, 'test'),
            ($1, 'visit', $2, now(), current_date, 'skipped', 'needs_changes', E'  \\n ', 'test'),
            ($1, 'visit', $2, now(), current_date, 'skipped', 'needs_changes', 'Add the date, please.', 'test')
     returning id`,
    [report.project_id, report.submitted_by],
  );
  fx.noReason = bad.slice(0, 2).map((r) => r.id);
  fx.withReason = bad[2].id;

  // Awkward CRM rows: a phone-only person, the same number written twice on one contact,
  // an address too long for the new list, a phone with no digit, and a contact whose main
  // person has no phone (its main phone is then the oldest).
  const [{ id: us }] = await q(`select 'US'::char(2) as id`);
  const rec = async (display) =>
    (await q(`insert into crm_records (display_name, record_kind, relationship_type, country_code) values ($1, 'individual', 'donor', $2) returning id`, [display, us]))[0].id;
  const person = async (recordId, nm, email, phone, isPrimary) =>
    (await q(`insert into crm_contacts (record_id, name, email, phone, is_primary) values ($1, $2, $3, $4, $5) returning id`, [recordId, nm, email, phone, isPrimary]))[0].id;
  fx.recPhones = await rec('Phone people');
  await person(fx.recPhones, 'Phone only', null, '(677) 756-6868', true);
  await person(fx.recPhones, 'Same number', 'same.number@example.org', '+677 756 6868', false);
  await person(fx.recPhones, 'No digits', `${'x'.repeat(250)}@example.org`, 'n/a', false);
  await person(fx.recPhones, 'Blank phone', 'blank.phone@example.org', '   ', false);
  fx.recFallback = await rec('Main person without a phone');
  await person(fx.recFallback, 'Main', 'main.nophone@example.org', null, true);
  await person(fx.recFallback, 'Second', 'second.phone@example.org', '+677 222 3333', false);
  await person(fx.recFallback, 'Third', 'third.phone@example.org', '+677 444 5555', false);

  // A project as scripts/load-srca-projects.mjs made it on production: no check-in rule
  // asks for its numbers, but one approved real baseline entry (reviewed_by null) holds
  // them. A pending entry and an approved example entry hold two more numbers.
  const metric = async (key, aggregation) =>
    Number((await q(`insert into metric_definitions (key, unit, value_type, aggregation, period) values ($1, 'things', 'integer', $2, 'all_time') returning id`, [key, aggregation]))[0].id);
  fx.mServed = await metric('zz_loader_served', 'sum');
  fx.mStations = await metric('zz_loader_stations', 'latest');
  fx.mPending = await metric('zz_loader_pending_only', 'latest');
  fx.mExample = await metric('zz_loader_example_only', 'latest');
  fx.mExtra = await metric('zz_rule_project_extra', 'max');
  const [{ id: loaderProject }] = await q(
    `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, start_date, status)
     select 'zz-loader-made', 'Loader made', project_type_id, focus_area_id, province_id, area_label, start_date, 'active'
       from projects order by id limit 1 returning id`,
  );
  fx.loaderProject = Number(loaderProject);
  const entry = async (projectId, status, isExample, values) => {
    const [{ id }] = await q(
      `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, client_app_version, is_example)
       values ($1, 'people_served', $2, now(), current_date, 'skipped', $3, 'test', $4) returning id`,
      [projectId, report.submitted_by, status, isExample],
    );
    for (const [metricId, value] of values) await q(`insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, $3)`, [id, metricId, value]);
  };
  await entry(fx.loaderProject, 'approved', false, [[fx.mStations, 105], [fx.mServed, 977]]);
  await entry(fx.loaderProject, 'pending_review', false, [[fx.mPending, 1]]);
  await entry(fx.loaderProject, 'approved', true, [[fx.mExample, 1]]);

  // A project with check-in rules: an approved real entry repeats a number a rule asks for
  // (preferably one that does not add up, so it is Required) and adds one no rule asks for.
  const [ruled] = await q(
    `select r.project_id, m.metric_definition_id, md.aggregation
       from project_checkin_rules r
       join project_checkin_rule_metrics m on m.rule_id = r.id
       join metric_definitions md on md.id = m.metric_definition_id
      where r.is_active
      order by (md.aggregation <> 'sum') desc, r.project_id, m.metric_definition_id
      limit 1`,
  );
  fx.ruleProject = Number(ruled.project_id);
  fx.ruleMetric = Number(ruled.metric_definition_id);
  fx.ruleMetricRequired = ruled.aggregation !== 'sum';
  await entry(fx.ruleProject, 'approved', false, [[fx.ruleMetric, 7], [fx.mExtra, 3]]);
}

/** The indicators item 10 must give each project, worked out here without SQL tricks. */
// An independent statement, in plain JavaScript, of the indicator rule the
// migration writes in SQL. If the two ever disagree the first test fails, so the SQL
// is checked against the rule rather than against itself.
async function expectedIndicators() {
  const rules = await q(`select id, project_id, entry_type, sort_order from project_checkin_rules where is_active`);
  const ruleMetrics = await q(`select rule_id, metric_definition_id from project_checkin_rule_metrics`);
  const metrics = await q(`select id, key, aggregation from metric_definitions`);
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  const byId = new Map(metrics.map((m) => [Number(m.id), m]));
  const DEFAULTS = { people_served: ['people_served'], business_metrics: ['employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress'] };
  const perProject = new Map();
  const add = (projectId, metricId, sort) => {
    if (!perProject.has(projectId)) perProject.set(projectId, new Map());
    const m = perProject.get(projectId);
    m.set(metricId, Math.min(m.get(metricId) ?? Infinity, sort));
  };
  for (const r of rules) {
    for (const rm of ruleMetrics.filter((x) => Number(x.rule_id) === Number(r.id))) add(Number(r.project_id), Number(rm.metric_definition_id), r.sort_order);
    for (const key of DEFAULTS[r.entry_type] ?? []) if (byKey.has(key)) add(Number(r.project_id), Number(byKey.get(key).id), r.sort_order);
  }
  // Then every number in an approved, non-example entry that no rule asked for: after the
  // rule numbers (by metric id), never Required.
  const reported = await q(
    `select distinct fr.project_id, fmv.metric_definition_id
       from field_metric_values fmv join field_reports fr on fr.id = fmv.report_id
      where fr.status = 'approved' and not fr.is_example`,
  );
  const fromEntries = new Map();
  for (const v of reported) {
    const [projectId, metricId] = [Number(v.project_id), Number(v.metric_definition_id)];
    if (perProject.get(projectId)?.has(metricId)) continue;
    if (!fromEntries.has(projectId)) fromEntries.set(projectId, []);
    fromEntries.get(projectId).push(metricId);
  }
  const out = [];
  for (const projectId of new Set([...perProject.keys(), ...fromEntries.keys()])) {
    const ruled = [...(perProject.get(projectId) ?? new Map()).entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const extra = (fromEntries.get(projectId) ?? []).sort((a, b) => a - b);
    const ordered = [...ruled.map(([metricId]) => [metricId, byId.get(metricId).aggregation !== 'sum']), ...extra.map((metricId) => [metricId, false])];
    ordered.forEach(([metricId, required], i) => {
      out.push({ project_id: projectId, metric_definition_id: metricId, required, sort_order: Math.min(999, 10 * (i + 1)) });
    });
  }
  return out.sort((a, b) => a.project_id - b.project_id || a.sort_order - b.sort_order);
}

/** Everything the data steps touch, to compare a second run with the first. */
// Every table and constraint the migration touches. Comparing two snapshots shows
// that a second run changed nothing (idempotence).
async function snapshot() {
  return {
    indicators: await q(`select * from project_indicators order by project_id, metric_definition_id`),
    emails: await q(`select * from crm_contact_emails order by id`),
    phones: await q(`select * from crm_contact_phones order by id`),
    reports: await q(`select id, status, review_comment, updated_at from field_reports order by id`),
    settings: await q(`select key, value, updated_by, updated_at from settings order by key`),
    projects: await q(`select * from projects order by id`),
    contacts: await q(`select * from crm_contacts order by id`),
    constraints: await q(`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`),
  };
}

let expected;
let first;

// Build the old state, work out the expected indicators from it, run the migration
// once, and keep a snapshot for the "second run" test.
before(async () => {
  await preMigrationState();
  expected = await expectedIndicators();
  await su.query(FILE);
  first = await snapshot();
});

// ---------------------------------------------------------------------------------

describe('the redesign migration on a database from before it', () => {
  test('each project gets the indicators its active check-in rules asked for, then its approved entries’ numbers; sums start optional', async () => {
    assert.ok(expected.length > 5, `the example build has indicators to expect (${expected.length})`);
    const got = (await q(`select project_id, metric_definition_id, required, sort_order from project_indicators order by project_id, sort_order`)).map((r) => ({
      project_id: Number(r.project_id),
      metric_definition_id: Number(r.metric_definition_id),
      required: r.required,
      sort_order: r.sort_order,
    }));
    assert.deepEqual(got, expected);
    const sums = await q(`select count(*)::int as n from project_indicators pi join metric_definitions md on md.id = pi.metric_definition_id where md.aggregation = 'sum' and pi.required`);
    assert.equal(sums[0].n, 0, 'no adding-up number is required (it would be counted twice)');
  });

  test('a loader-made project gets the numbers of its approved real entries, optional; a rule number keeps its place and Required', async () => {
    const of = async (projectId) =>
      (await q(`select metric_definition_id, required, sort_order from project_indicators where project_id = $1 order by sort_order`, [projectId])).map((r) => ({
        metric: Number(r.metric_definition_id),
        required: r.required,
        sort_order: r.sort_order,
      }));
    // No check-in rule: its baseline figures, by metric id, neither one Required (even the
    // one that does not add up). A pending entry's and an example entry's numbers are not added.
    assert.deepEqual(await of(fx.loaderProject), [
      { metric: fx.mServed, required: false, sort_order: 10 },
      { metric: fx.mStations, required: false, sort_order: 20 },
    ]);
    // With rules: the rule's number keeps the place and Required it has without entries;
    // the number only an entry holds comes last and is optional.
    const ruled = await of(fx.ruleProject);
    const rule = ruled.find((r) => r.metric === fx.ruleMetric);
    assert.equal(rule.required, fx.ruleMetricRequired);
    assert.ok(fx.ruleMetricRequired, 'the example build has a rule number that does not add up (so this case means something)');
    assert.deepEqual(ruled.at(-1), { metric: fx.mExtra, required: false, sort_order: 10 * ruled.length });
    assert.equal(ruled.filter((r) => r.metric === fx.mExtra).length, 1);
  });

  test('a sent-back entry without a reason gets the placeholder; one with a reason keeps it', async () => {
    const rows = await q(`select id, review_comment from field_reports where id = any($1::uuid[])`, [[...fx.noReason, fx.withReason]]);
    const by = new Map(rows.map((r) => [r.id, r.review_comment]));
    for (const id of fx.noReason) assert.equal(by.get(id), PLACEHOLDER);
    assert.equal(by.get(fx.withReason), 'Add the date, please.');
    const add = await su.query(
      `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, client_app_version)
       select project_id, 'visit', submitted_by, now(), current_date, 'skipped', 'needs_changes', 'test' from field_reports limit 1`,
    ).catch((err) => err);
    assert.equal(add.code, '23514', 'a new sent-back entry needs a reason');
  });

  test('the CHECKs: photos entries, help pictures, the story subject, no "email or phone" rule', async () => {
    const def = (t, c) => first.constraints.find((x) => x.t === t && x.conname === c)?.def ?? '';
    assert.match(def('field_reports', 'field_reports_entry_type_check'), /'photos'/);
    assert.match(def('media', 'media_kind_check'), /'help_picture'/);
    assert.match(def('media', 'media_help_pictures_private'), /keep_internal/);
    assert.match(def('field_reports', 'field_reports_about_name_only_stories'), /story/);
    assert.equal(def('crm_contacts', 'crm_contacts_needs_email_or_phone'), '');
  });

  test('settings: Solomon Islands time, the fixed values, the signature; the team inbox waits for its own file', async () => {
    const s = Object.fromEntries((await q(`select key, value from settings`)).map((r) => [r.key, r.value]));
    assert.equal(s.staff_time_zone, 'Pacific/Guadalcanal');
    assert.equal(s.show_example_data, false);
    assert.equal(s.require_publish_approval, false);
    assert.deepEqual(s.business_days, [1, 2, 3, 4, 5]);
    assert.equal(s.notification_email, null);
    assert.match(s.email_signature, /^\{name\}\nSolomon Rise & Care Association\n/);
    assert.equal(s.email_signature_logo, true);
    const [{ today, fallback }] = await q(
      `select srca_today() as today, (now() at time zone 'Pacific/Guadalcanal')::date as fallback`,
    );
    assert.equal(String(today), String(fallback));
  });

  test('CRM: every address in the new lists, one main email and phone per contact, a number once by its digits', async () => {
    const contacts = await q(`select id, record_id, email, phone, is_primary from crm_contacts order by id`);
    const emails = await q(`select record_id, email::text as email, is_primary from crm_contact_emails`);
    const phones = await q(`select record_id, phone, is_primary, created_at from crm_contact_phones`);
    for (const c of contacts.filter((x) => x.email && x.email.length <= 254)) {
      assert.ok(emails.some((e) => Number(e.record_id) === Number(c.record_id) && e.email.toLowerCase() === c.email.toLowerCase()), `${c.email} is in the list`);
    }
    assert.ok(!emails.some((e) => e.email.length > 254), 'an address too long for the list is left out (and counted in a notice)');
    const records = new Set(contacts.map((c) => Number(c.record_id)));
    for (const r of records) {
      const mine = emails.filter((e) => Number(e.record_id) === r);
      if (mine.length) assert.equal(mine.filter((e) => e.is_primary).length, 1, `record ${r}: one main email`);
      const main = contacts.find((c) => Number(c.record_id) === r && c.is_primary);
      if (main?.email && main.email.length <= 254) assert.equal(mine.find((e) => e.is_primary).email.toLowerCase(), main.email.toLowerCase(), `record ${r}: the main person's address is the main one`);
      const nums = phones.filter((p) => Number(p.record_id) === r);
      if (nums.length) assert.equal(nums.filter((p) => p.is_primary).length, 1, `record ${r}: one main phone`);
      assert.equal(new Set(nums.map((p) => digits(p.phone))).size, nums.length, `record ${r}: each number once`);
    }
    const mine = phones.filter((p) => Number(p.record_id) === Number(fx.recPhones));
    assert.deepEqual(mine.map((p) => digits(p.phone)), ['6777566868'], 'the same number written two ways is kept once; no-digit and blank phones are not copied');
    assert.equal(mine[0].is_primary, true);
    assert.equal(mine[0].phone, '(677) 756-6868', 'the main person’s way of writing it');
    const fb = phones.filter((p) => Number(p.record_id) === Number(fx.recFallback)).sort((a, b) => a.created_at - b.created_at);
    assert.equal(fb.length, 2);
    assert.equal(fb.find((p) => p.is_primary).phone, '+677 222 3333', 'without a main person’s phone, the oldest is the main one');
  });

  // The public point is the exact spot rounded to two decimals (about 1 km), kept in
  // step by a trigger, so even a direct SQL write cannot publish a point that differs
  // from the rounded exact one.
  test('the public map point follows an exact spot, rounded; without one it is left alone', async () => {
    const [p] = await q(`select id, public_lat, public_lon from projects where public_lat is not null order by id limit 1`);
    const [same] = await q(`update projects set name = name where id = $1 returning public_lat, public_lon`, [p.id]);
    assert.deepEqual([same.public_lat, same.public_lon], [p.public_lat, p.public_lon]);
    const [moved] = await q(`update projects set exact_lat = -9.435, exact_lon = 159.955 where id = $1 returning public_lat, public_lon`, [p.id]);
    assert.deepEqual([Number(moved.public_lat), Number(moved.public_lon)], [-9.44, 159.96]);
    const [forced] = await q(`update projects set public_lat = -5.00 where id = $1 returning public_lat`, [p.id]);
    assert.equal(Number(forced.public_lat), -9.44, 'a direct write cannot move the public point away from the exact spot');
    await q(`update projects set exact_lat = null, exact_lon = null, public_lat = $2, public_lon = $3 where id = $1`, [p.id, p.public_lat, p.public_lon]);
  });

  test('2026-12-03-users-last-seen-updated-at.sql: a last-active write then leaves users.updated_at alone; a real change still moves it', async () => {
    const [u] = await q(`insert into users (email, display_name, status) values ('last.seen@example.org', 'Last Seen', 'invited') returning id, updated_at`);
    // JavaScript dates hold milliseconds and Postgres microseconds: wait 2 ms first, so
    // a write right after the insert can't land in the same millisecond.
    const touch = async () => {
      await q('select pg_sleep(0.002)');
      return (await q(`update users set last_seen_at = clock_timestamp(), last_seen_app = 'field' where id = $1 returning updated_at`, [u.id]))[0].updated_at;
    };
    const before = await touch();
    assert.ok(before.getTime() > u.updated_at.getTime(), 'before the file (old trigger): last active moved updated_at');
    await su.query(LAST_SEEN);
    await su.query(LAST_SEEN); // safe to run again by hand
    assert.equal((await touch()).getTime(), before.getTime(), 'last active is not an edit of the account');
    await q('select pg_sleep(0.002)');
    const [named] = await q(`update users set display_name = 'Last Seen, renamed' where id = $1 returning updated_at`, [u.id]);
    assert.ok(named.updated_at.getTime() > before.getTime(), 'a real change moves updated_at');
    await q(`delete from users where id = $1`, [u.id]);
  });

  // The goal view feeds public pages, so it must not read the exact GPS, a street
  // address or the name a story is about. information_schema shows which columns each
  // view reads; it lists only tables the current role may use, which for this superuser
  // client is every table (public-privacy-guard.test.js reads pg_depend for the app role).
  test('v_project_goal_progress has one row per project, and reads no staff-only column', async () => {
    const [{ n, projects }] = await q(`select (select count(*)::int from v_project_goal_progress) as n, (select count(*)::int from projects) as projects`);
    assert.equal(n, projects);
    const leaks = await q(
      `select view_name, table_name, column_name from information_schema.view_column_usage
        where view_schema = 'public' and ((table_name = 'projects' and column_name in ('exact_lat', 'exact_lon', 'address'))
           or (table_name = 'field_reports' and column_name in ('about_name', 'gps_lat', 'gps_lon')))`,
    );
    assert.deepEqual(leaks, []);
  });

  test('a goal: the approved total for a sum, the latest approved value otherwise; public while the project is on the website', async () => {
    const [proj] = await q(`select p.id from projects p where exists (select 1 from field_reports r where r.project_id = p.id) order by p.id limit 1`);
    const [md] = await q(`insert into metric_definitions (key, unit, value_type, aggregation, period) values ('zz_goal_trees', 'trees', 'integer', 'sum', 'year') returning id`);
    const [latest] = await q(`insert into metric_definitions (key, unit, value_type, aggregation, period) values ('zz_goal_pct', 'percent', 'integer', 'latest', 'month') returning id`);
    const reports = await q(`select id, status from field_reports where project_id = $1 order by visit_date, id`, [proj.id]);
    const approved = reports.filter((r) => r.status === 'approved');
    assert.ok(approved.length >= 1, 'the project has approved entries');
    await q(`insert into field_metric_values (report_id, metric_definition_id, value) select id, $1, 30 from field_reports where project_id = $2 and status = 'approved'`, [md.id, proj.id]);
    await q(`insert into field_metric_values (report_id, metric_definition_id, value) select id, $1, 1000 from field_reports where project_id = $2 and status <> 'approved'`, [md.id, proj.id]);
    await q(`update settings set value = 'true' where key = 'show_example_data'`);
    await q(`update projects set progress_mode = 'goal', goal_metric_id = $2, goal_target = 60, is_published = true where id = $1`, [proj.id, md.id]);
    let [g] = await q(`select * from v_project_goal_progress where project_id = $1`, [proj.id]);
    assert.equal(g.progress_mode, 'goal');
    assert.equal(Number(g.goal_total), 30 * approved.length, 'only approved entries add up');
    assert.equal(g.goal_pct, Math.min(100, Math.floor((100 * 30 * approved.length) / 60)));
    assert.equal(g.public_goal_shown, true);
    assert.equal(Number(g.public_goal_total), Number(g.goal_total));
    await q(`update projects set is_published = false where id = $1`, [proj.id]);
    [g] = await q(`select * from v_project_goal_progress where project_id = $1`, [proj.id]);
    assert.equal(g.public_goal_shown, false, 'not on the website: no public reading');
    assert.equal(g.public_goal_total, null);
    await q(`insert into field_metric_values (report_id, metric_definition_id, value) select id, $1, 40 + row_number() over (order by visit_date, received_at, id) from field_reports where project_id = $2 and status = 'approved'`, [latest.id, proj.id]);
    await q(`update projects set goal_metric_id = $2, goal_target = 100, is_published = true where id = $1`, [proj.id, latest.id]);
    [g] = await q(`select * from v_project_goal_progress where project_id = $1`, [proj.id]);
    assert.equal(Number(g.goal_total), 40 + approved.length, 'the latest approved value');
    await q(`update projects set progress_mode = 'ongoing', goal_metric_id = null, goal_target = null where id = $1`, [proj.id]);
    [g] = await q(`select * from v_project_goal_progress where project_id = $1`, [proj.id]);
    assert.equal(g.goal_countable, false);
    assert.equal(g.goal_total, null);
    await q(`delete from field_metric_values where metric_definition_id in ($1, $2)`, [md.id, latest.id]);
    await q(`delete from metric_definitions where id in ($1, $2)`, [md.id, latest.id]);
    await q(`update settings set value = 'false' where key = 'show_example_data'`);
  });

  test('a second run changes nothing', async () => {
    const before = await snapshot();
    await su.query(FILE);
    const after = await snapshot();
    assert.deepEqual(after, before);
  });

  test('the team inbox file sets contact@ only while no inbox is set, and changes nothing the second time', async () => {
    await su.query(INBOX);
    const read = async () => (await q(`select value, updated_at from settings where key = 'notification_email'`))[0];
    const once = await read();
    assert.equal(once.value, 'contact@solomonriseandcare.org');
    await su.query(INBOX);
    assert.deepEqual(await read(), once);
    await q(`update settings set value = '"office@example.org"' where key = 'notification_email'`);
    await su.query(INBOX);
    assert.equal((await read()).value, 'office@example.org', 'an inbox an admin chose stays');
  });
});

// ---------------------------------------------------------------------------------

// srca_crm_merge folds one CRM record into another in a single database function,
// so a merge is all or nothing. asRole() runs each call as srca_app (or
// srca_readonly) inside a transaction that is always rolled back, which keeps the
// fixtures for the next test.
describe('srca_crm_merge (Inquiries → Contacts), as the app', () => {
  before(async () => {
    // The contact to merge away: an example record with a university application, plus
    // a record-level note, an email record and a long note.
    const [app] = await q(`select record_id from applications order by id limit 1`);
    fx.other = Number(app.record_id);
    const [{ id: keep }] = await q(`insert into crm_records (display_name, record_kind, relationship_type, country_code, notes) values ('Keep me', 'individual', 'donor', 'US', $1) returning id`, ['k'.repeat(2500)]);
    fx.keep = Number(keep);
    await q(`update crm_records set notes = $2 where id = $1`, [fx.other, 'o'.repeat(2500)]);
    const [{ id: kp }] = await q(`insert into crm_contacts (record_id, name, email, phone, is_primary) values ($1, 'Keeper', 'keeper@example.org', '+677 111 2222', true) returning id`, [fx.keep]);
    fx.keepPerson = Number(kp);
    await q(`insert into crm_contact_emails (record_id, email, is_primary) values ($1, 'keeper@example.org', true), ($1, 'keeper.two@example.org', false)`, [fx.keep]);
    await q(`insert into crm_contact_phones (record_id, phone, is_primary) values ($1, '+677 111 2222', true)`, [fx.keep]);
    await q(`insert into crm_contact_phones (record_id, phone) values ($1, '(677) 111-2222'), ($1, '+1 555 0000')`, [fx.other]);
    await q(`insert into crm_notes (record_id, kind, body) values ($1, 'note', 'About the other one')`, [fx.other]);
    await q(`insert into email_log (to_email, template_key, subject, related_type, related_id) values ('x@example.org', 'test', 'Hello', 'crm_record', $1)`, [String(fx.other)]);
    const [inq] = await q(`select id from inquiries order by id limit 1`);
    await q(`update inquiries set possible_duplicate_record_id = $1, possible_duplicate_of = null where id = $2`, [fx.other, inq.id]);
    fx.dupInquiry = Number(inq.id);
    fx.counts = (await q(
      `select (select count(*)::int from crm_contacts where record_id = $1) as persons,
              (select count(*)::int from inquiries where record_id = $1) as inquiries,
              (select count(*)::int from applications where record_id = $1) as applications,
              (select count(*)::int from crm_notes where record_id = $1) as notes,
              (select count(*)::int from crm_contact_emails where record_id = $1) as emails,
              (select count(*)::int from crm_contact_phones where record_id = $1) as phones`,
      [fx.other],
    ))[0];
    const [mainOther] = await q(`select id from crm_contact_emails where record_id = $1 order by id limit 1`, [fx.other]);
    fx.mainEmail = mainOther ? Number(mainOther.id) : null;
  });

  test('refuses the same contact twice, and a main email from a third contact (22023)', async () => {
    const same = await asRole('srca_app', () => su.query('select srca_crm_merge($1, $1, null)', [fx.keep]));
    assert.equal(same.code, '22023');
    const [third] = await q(`select id from crm_contact_emails where record_id not in ($1, $2) limit 1`, [fx.keep, fx.other]);
    const res = await asRole('srca_app', () => su.query('select srca_crm_merge($1, $2, $3)', [fx.keep, fx.other, third.id]));
    assert.equal(res.code, '22023');
  });

  test('srca_readonly cannot run it', async () => {
    const res = await asRole('srca_readonly', () => su.query('select srca_crm_merge($1, $2, null)', [fx.keep, fx.other]));
    assert.equal(res.code, '42501');
  });

  // A table the function does not know about still points at the record: the merge
  // must refuse (foreign key error) instead of deleting the record and losing that row.
  test('refuses (23503) while a table it does not know still refers to the contact', async () => {
    await q(`create table zz_merge_probe (id int primary key, record_id bigint references crm_records (id))`);
    await q(`grant select on zz_merge_probe to srca_app`);
    await q(`insert into zz_merge_probe values (1, $1)`, [fx.other]);
    try {
      const res = await asRole('srca_app', () => su.query('select srca_crm_merge($1, $2, null)', [fx.keep, fx.other]));
      assert.equal(res.code, '23503', res.message);
      assert.match(res.message, /still refers/);
    } finally {
      await q(`drop table zz_merge_probe`);
    }
  });

  test('moves everything to the kept contact, keeps the chosen main email, a shared number once, then deletes the other', async () => {
    const res = await asRole('srca_app', async () => {
      const [{ moved }] = (await su.query('select srca_crm_merge($1, $2, $3) as moved', [fx.keep, fx.other, fx.mainEmail])).rows;
      // Both ids are integers read from the database, so they are written into the text.
      const look = async (sql) => (await su.query(sql.replaceAll('$1', String(fx.keep)).replaceAll('$2', String(fx.other)))).rows;
      return {
        moved,
        gone: (await look(`select count(*)::int as n from crm_records where id = $2 and $1 is not null`))[0].n,
        persons: (await look(`select count(*)::int as n from crm_contacts where record_id = $1 and $2 is not null`))[0].n,
        primaries: (await look(`select count(*)::int as n from crm_contacts where record_id = $1 and is_primary and $2 is not null`))[0].n,
        keeperStillMain: (await look(`select is_primary from crm_contacts where record_id = $1 and email = 'keeper@example.org' and $2 is not null`))[0].is_primary,
        inquiries: (await look(`select count(*)::int as n from inquiries where record_id = $1 and $2 is not null`))[0].n,
        applications: (await look(`select count(*)::int as n from applications where record_id = $1 and $2 is not null`))[0].n,
        notes: (await look(`select count(*)::int as n from crm_notes where record_id = $1 and $2 is not null`))[0].n,
        emails: await look(`select id, email::text as email, is_primary from crm_contact_emails where record_id = $1 and $2 is not null order by id`),
        phones: await look(`select phone, is_primary from crm_contact_phones where record_id = $1 and $2 is not null order by id`),
        emailLog: (await look(`select count(*)::int as n from email_log where related_type = 'crm_record' and related_id = $1::text and $2 is not null`))[0].n,
        dup: (await look(`select possible_duplicate_record_id from inquiries where id = ${fx.dupInquiry} and $1 is not null and $2 is not null`))[0].possible_duplicate_record_id,
        notesText: (await look(`select notes from crm_records where id = $1 and $2 is not null`))[0].notes,
      };
    });
    assert.ok(res.ok, res.message);
    const v = res.value;
    assert.equal(v.gone, 0, 'the other contact is deleted');
    assert.equal(v.persons, 1 + fx.counts.persons);
    assert.equal(v.primaries, 1, 'one main person');
    assert.equal(v.keeperStillMain, true);
    assert.equal(v.inquiries, fx.counts.inquiries, 'inquiries follow their person');
    assert.ok(fx.counts.applications >= 1);
    assert.equal(v.applications, fx.counts.applications, 'applications follow their person');
    assert.ok(v.notes >= fx.counts.notes, 'timeline notes moved');
    assert.equal(v.emails.length, 2 + fx.counts.emails, 'every email kept');
    assert.deepEqual(v.emails.filter((e) => e.is_primary).map((e) => Number(e.id)), fx.mainEmail ? [fx.mainEmail] : [v.emails[0].id].map(Number), 'the chosen main email');
    assert.deepEqual(
      v.phones.map((p) => digits(p.phone)).sort(),
      ['15550000', '6771112222'],
      'a number both had is kept once',
    );
    assert.equal(v.phones.find((p) => p.is_primary).phone, '+677 111 2222', 'the kept contact’s main phone stays main');
    assert.ok(v.emailLog >= 1, 'email records point at the kept contact');
    assert.equal(v.dup, null, 'a duplicate suggestion pointing inside the contact is cleared');
    assert.equal(v.notesText.length, 4000, 'both notes, joined and capped at 4000');
    assert.match(v.notesText, /^k+\n\no+$/);
    assert.equal(v.moved.persons, fx.counts.persons);
    assert.equal(v.moved.phonesAlreadyThere, 1);
  });
});
