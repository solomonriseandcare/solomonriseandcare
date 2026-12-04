// db/migrations/2026-12-05-adjustments-removals.sql (DECISIONS §160) on a database put
// back into the state before it: the example build (seed-demo.sql) without
// metric_definitions.allows_removals and its CHECK, without the trigger
// field_metric_values_sign_rules and its function, with field_reports_entry_type_check
// as it was (no 'adjustment'), and the nine views as they were at 0c4983a
// (tests/fixtures/pre-adjustments-views.sql). The file runs as psql would run it (the
// whole file, its own BEGIN/COMMIT, as srca_owner), then again: the second run must
// change nothing. The result must equal a fresh build of db/schema.sql (columns,
// constraints, indexes, triggers, views, functions and grants), and the public figures
// must be the same rows as before it (no adjustment exists yet).
//
// How it sets up: this file does not start the app. useTestDb() builds its own database
// from schema, seed and the example build, which is the state after the migration.
// before() records that state's catalog, then preMigrationState() takes away what the
// migration adds and puts back what it changed. The tests run in order and share that
// one database. tests/api/db-migrate.test.js runs the same file on a current build
// through the real runner (and db:migrate after every older file).
// Why it matters: production is upgraded by running this file on a database full of
// real data; the code is tested against fresh builds of db/schema.sql.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { DB_DIR, ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';
import { topLevelStatements } from '../../scripts/lib/sqltx.mjs';

const FILE_NAME = '2026-12-05-adjustments-removals.sql';
const FILE = readFileSync(path.join(DB_DIR, 'migrations', FILE_NAME), 'utf8');
const OLD_VIEWS = readFileSync(path.join(ROOT_DIR, 'tests', 'fixtures', 'pre-adjustments-views.sql'), 'utf8');
const VIEWS = [
  'v_pillar_results', 'v_pillar_metric_entries', 'v_project_results', 'v_public_results', 'v_public_metric_entries',
  'v_business_figures', 'v_project_goal_progress', 'v_project_progress', 'v_checkins',
];

const { name, adminUrl } = await useTestDb({ files: ['seed-demo.sql'] });
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const su = new pg.Client({ connectionString: target.toString() });
await su.connect();
registerTeardown(() => su.end());
const q = async (sql, params) => (await su.query(sql, params)).rows;

/** The catalog db-migrate.test.js compares, ACL items sorted. */
async function catalog() {
  const rows = await q(`
    select 'col ' || table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable || ' default=' || coalesce(column_default, '') as x
      from information_schema.columns where table_schema = 'public' and table_name <> 'schema_migrations'
    union all
    select 'con ' || c.relname || '.' || k.conname || ' ' || pg_get_constraintdef(k.oid) || ' valid=' || k.convalidated
      from pg_constraint k join pg_class c on c.oid = k.conrelid
     where k.connamespace = 'public'::regnamespace and c.relname <> 'schema_migrations'
    union all
    select 'grant ' || table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type
      from information_schema.column_privileges where table_schema = 'public' and table_name <> 'schema_migrations'
    union all
    select 'idx ' || indexname || ' ' || indexdef from pg_indexes where schemaname = 'public' and tablename <> 'schema_migrations'
    union all
    select 'trg ' || c.relname || '.' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
    union all
    select 'view ' || c.relname || ' ' || pg_get_viewdef(c.oid) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
    union all
    select 'fn ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) || ' ' || coalesce(p.proacl::text, 'default')
      from pg_proc p where p.pronamespace = 'public'::regnamespace
    union all
    select 'acl ' || c.relname || ' ' || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a), 'default')
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'S') and c.relname not like 'schema_migrations%'
    order by 1`);
  return rows.map((r) => r.x);
}

// Undo the migration: drop what it adds, restore the old CHECK and the old views.
async function preMigrationState() {
  await q(`
    drop view ${VIEWS.join(', ')};
    drop trigger field_metric_values_sign_rules on field_metric_values;
    drop function field_metric_values_sign_rules();
    alter table metric_definitions drop constraint metric_definitions_removals_only_when_added_up;
    alter table metric_definitions drop column allows_removals;
    alter table field_reports drop constraint field_reports_entry_type_check;
    alter table field_reports add constraint field_reports_entry_type_check
      check (entry_type in ('visit', 'people_served', 'business_metrics', 'story', 'photos'));
  `);
  await su.query('begin');
  await su.query('set local role srca_owner');
  await su.query(OLD_VIEWS);
  await su.query('commit');
  await q(`
    do $$ declare v record; begin
      for v in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' loop
        execute format('revoke insert, update, delete on %I from srca_app', v.relname);
      end loop;
    end $$;
    grant select on ${VIEWS.join(', ')} to srca_app, srca_readonly;`);
}

/** Run the whole file as psql does (its BEGIN/COMMIT, SET LOCAL ROLE srca_owner). */
// The files dated after this one, in name order (2026-12-06-goal-progress-needs-entry.sql
// replaces v_project_goal_progress again). db/schema.sql is the state after all of them,
// so each run applies this file and then those, as every real database applies them.
const LATER = readdirSync(path.join(DB_DIR, 'migrations'))
  .filter((f) => f.endsWith('.sql') && f > FILE_NAME)
  .sort()
  .map((f) => readFileSync(path.join(DB_DIR, 'migrations', f), 'utf8'));
const migrate = async () => {
  await su.query(FILE);
  for (const later of LATER) await su.query(later);
};

// The public figures and progress, read the same way before and after: with no
// adjustment and no minus number the new views return the same rows.
const figures = async () => ({
  results: await q(`select * from v_public_results order by metric_definition_id`),
  project: await q(`select * from v_project_results order by project_id, metric_definition_id`),
  pillar: await q(`select * from v_pillar_results order by pillar_id, metric_definition_id`),
  entries: await q(`select * from v_public_metric_entries order by metric_definition_id, report_id`),
  goals: await q(`select * from v_project_goal_progress order by project_id`),
  progress: await q(`select * from v_project_progress order by project_id`),
  business: await q(`select * from v_business_figures order by business_profile_id`),
});

let fresh;
let oldFigures;
before(async () => {
  fresh = await catalog();
  await preMigrationState();
  // Example data on, so the example build's entries feed every view.
  await q(`update settings set value = 'true' where key = 'show_example_data'`);
  oldFigures = await figures();
});

describe(FILE_NAME, () => {
  test("BEGIN, then set local lock_timeout = '2s' and set local role srca_owner, ending with COMMIT", () => {
    const statements = topLevelStatements(FILE, FILE_NAME)
      .map(({ start, end }) => FILE.slice(start, end).replace(/--[^\n]*/g, '').trim())
      .filter(Boolean);
    assert.match(statements[0], /^begin$/i);
    assert.equal(statements[1], "set local lock_timeout = '2s'");
    assert.equal(statements[2], 'set local role srca_owner');
    assert.match(statements.at(-1), /^commit$/i);
  });

  test('sorts after 2026-12-04-final-polish.sql (the runners apply files in name order)', () => {
    assert.ok(FILE_NAME > '2026-12-04-final-polish.sql');
  });

  test('the pre-migration state is what the old app had', async () => {
    assert.notDeepEqual(await catalog(), fresh);
    assert.equal((await q(`select 1 from information_schema.columns where table_name = 'metric_definitions' and column_name = 'allows_removals'`)).length, 0);
    assert.ok(oldFigures.results.length > 0 && oldFigures.entries.length > 0, 'the example build has public figures');
  });

  test('runs on it, and the result is a fresh build of db/schema.sql', async () => {
    await migrate();
    assert.deepEqual(await catalog(), fresh);
  });

  test('with no adjustment and no minus number every view returns the rows it did', async () => {
    assert.deepEqual(await figures(), oldFigures);
  });

  test('a second run changes nothing', async () => {
    const beforeRun = { catalog: await catalog(), figures: await figures() };
    await migrate();
    assert.deepEqual(await catalog(), beforeRun.catalog);
    assert.deepEqual(await figures(), beforeRun.figures);
  });

  test('after it (as srca_app): a minus number only on an adjustment or a removals indicator', async () => {
    const [project] = await q(`select id from projects order by id limit 1`);
    const [user] = await q(`select id from users order by id limit 1`);
    const [metric] = await q(`select id from metric_definitions where aggregation = 'sum' and lower(btrim(unit)) not in ('percent', '%') order by id limit 1`);
    const tryValue = async (entryType, value, { removals = false } = {}) => {
      await su.query('begin');
      try {
        if (removals) await q(`update metric_definitions set allows_removals = true where id = $1`, [metric.id]);
        await su.query('set local role srca_app');
        const id = randomUUID();
        await q(
          `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, client_app_version, note)
           values ($1, $2, $3, $4, now(), current_date, 'skipped', 'test', 'A reason long enough')`,
          [id, project.id, entryType, user.id],
        );
        await q(`insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, $3)`, [id, metric.id, value]);
        return 'ok';
      } catch (err) {
        return `${err.code} ${err.constraint}`;
      } finally {
        await su.query('rollback');
      }
    };
    assert.equal(await tryValue('visit', -3), '23514 field_metric_values_sign_rules');
    assert.equal(await tryValue('visit', -3, { removals: true }), 'ok');
    assert.equal(await tryValue('adjustment', -3), 'ok');
    assert.equal(await tryValue('adjustment', 0), '23514 field_metric_values_sign_rules');
    assert.equal(await tryValue('visit', 3), 'ok');
  });

  test('allows_removals only on an indicator that is added up', async () => {
    const [latest] = await q(`select id from metric_definitions where aggregation <> 'sum' order by id limit 1`);
    await assert.rejects(q(`update metric_definitions set allows_removals = true where id = $1`, [latest.id]), (err) => err.constraint === 'metric_definitions_removals_only_when_added_up');
  });
});
