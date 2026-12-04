// db/migrations/2026-12-07-project-indicator-website-choice.sql (DECISIONS §164) on a
// database put back into the state before it: the example build (seed-demo.sql) without
// the table project_indicator_website_off. The file runs as psql would run it (the whole
// file, its own BEGIN/COMMIT, as srca_owner), then again: the second run must change
// nothing. The result must equal a fresh build of db/schema.sql (columns, constraints,
// indexes, triggers, views, functions and grants). It refuses to run, changing nothing,
// on a database without either 2026-12-05 file.
//
// Public figures: every public place that follows a project's On website switch (the
// project page's Results, its field updates' figures, update emails, the map card and
// the business page) filters with services/public-safe.js shownOnProjectSql. This file
// reads the public rows with the filter production runs today (c727501's text, copied
// below as OLD_SHOWN) before the migration, and with the new filter after it: with no
// indicator switched off they are the same rows, and with a ticked indicator switched
// off too. Then the rule the new filter adds: an unticked indicator is hidden only by a
// row in the new table, and a project_indicators row (all the previous app ever
// writes) always decides over one.
//
// The previous app itself on the migrated database (c727501 never names the new table)
// was checked by booting it there and reading its public and admin pages (PR for §164).
//
// Set-up: createTestApp on the example build (the app is only used for the module
// imports and its pool), plus a superuser client for the catalog and the DDL. The tests
// run in order and share that one database.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { createTestApp } from '../helpers/app.js';
import { DB_DIR } from '../../scripts/lib/dbsetup.mjs';
import { topLevelStatements } from '../../scripts/lib/sqltx.mjs';

const FILE_NAME = '2026-12-07-project-indicator-website-choice.sql';
const FILE = readFileSync(path.join(DB_DIR, 'migrations', FILE_NAME), 'utf8');

const { name, adminUrl } = await useTestDb({ files: ['seed-demo.sql'] });
const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const { shownOnProjectSql } = await import('../../src/services/public-safe.js');
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const su = new pg.Client({ connectionString: target.toString() });
await su.connect();
registerTeardown(() => su.end());
const q = async (sql, params) => (await su.query(sql, params)).rows;

// The filter production runs before §164 (c727501, services/public-safe.js).
const OLD_SHOWN = (project, metric) =>
  `not exists (select 1 from project_indicators pi_web where pi_web.project_id = ${project} and pi_web.metric_definition_id = ${metric} and not pi_web.on_website)`;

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

// The public rows each filtered place reads, with the given filter: project Results
// and map cards (v_project_results), field updates and update emails (each approved
// entry's numbers), and the business page's two figures.
const figures = async (shown) => ({
  results: await q(`select r.* from v_project_results r join v_public_metrics m on m.id = r.metric_definition_id
                     where ${shown('r.project_id', 'r.metric_definition_id')} order by r.project_id, r.metric_definition_id`),
  updates: await q(`select v.report_id, v.metric_definition_id, v.value from field_metric_values v
                      join field_reports fr on fr.id = v.report_id join v_public_metrics pm on pm.id = v.metric_definition_id
                     where fr.status = 'approved' and ${shown('fr.project_id', 'v.metric_definition_id')} order by 1, 2`),
  business: await q(`select p.id, ${shown('p.id', "(select id from metric_definitions where key = 'employees')")} as employees_shown,
                            ${shown('p.id', "(select id from metric_definitions where key = 'self_sustaining_progress')")} as progress_shown
                       from projects p order by p.id`),
});

const tableExists = async () => (await q(`select to_regclass('public.project_indicator_website_off') as t`))[0].t !== null;

// Run the whole file as psql does; a refusal leaves the session in a failed
// transaction, which is rolled back here.
async function runFile() {
  try {
    await su.query(FILE);
    return 'ok';
  } catch (err) {
    await su.query('rollback');
    return err.message;
  }
}

let fresh;
let oldNone;
let oldOneOff;
let switched;
before(async () => {
  fresh = await catalog();
  await q(`drop table project_indicator_website_off`);
  await q(`update settings set value = 'true' where key = 'show_example_data'`);
  oldNone = await figures(OLD_SHOWN);
  // One ticked indicator switched off on a project that has a public figure for it.
  [switched] = await q(`select pi.project_id, pi.metric_definition_id from project_indicators pi
                          join v_project_results r on r.project_id = pi.project_id and r.metric_definition_id = pi.metric_definition_id
                          join v_public_metrics m on m.id = pi.metric_definition_id
                         where r.value is not null order by 1, 2 limit 1`);
  await q(`update project_indicators set on_website = false where project_id = $1 and metric_definition_id = $2`, [switched.project_id, switched.metric_definition_id]);
  oldOneOff = await figures(OLD_SHOWN);
  await q(`update project_indicators set on_website = true where project_id = $1 and metric_definition_id = $2`, [switched.project_id, switched.metric_definition_id]);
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

  test('sorts after 2026-12-06-goal-progress-needs-entry.sql (the runners apply files in name order)', () => {
    assert.ok(FILE_NAME > '2026-12-06-goal-progress-needs-entry.sql');
  });

  test('the example build has public figures, and switching one off changes them', () => {
    assert.ok(switched, 'a ticked public indicator with a figure');
    assert.ok(oldNone.results.length > 0 && oldNone.updates.length > 0);
    assert.notDeepEqual(oldOneOff.results, oldNone.results);
  });

  test('refuses to run without either 2026-12-05 file, and changes nothing', async () => {
    await q(`alter table project_indicators rename column on_website to on_website_x`);
    assert.match(await runFile(), /Apply 2026-12-05-project-indicator-website\.sql first/);
    await q(`alter table project_indicators rename column on_website_x to on_website`);
    assert.equal(await tableExists(), false);

    await q(`alter trigger field_metric_values_sign_rules on field_metric_values rename to sign_rules_x`);
    assert.match(await runFile(), /Apply 2026-12-05-adjustments-removals\.sql first/);
    await q(`alter trigger sign_rules_x on field_metric_values rename to field_metric_values_sign_rules`);
    assert.equal(await tableExists(), false);
  });

  test('runs on it, and the result is a fresh build of db/schema.sql', async () => {
    assert.equal(await runFile(), 'ok');
    assert.deepEqual(await catalog(), fresh);
    assert.equal((await q(`select count(*)::int as n from project_indicator_website_off`))[0].n, 0);
  });

  test('with no indicator switched off the public rows are the ones production shows today', async () => {
    assert.deepEqual(await figures(shownOnProjectSql), oldNone);
  });

  test('with a ticked indicator switched off too', async () => {
    await q(`update project_indicators set on_website = false where project_id = $1 and metric_definition_id = $2`, [switched.project_id, switched.metric_definition_id]);
    try {
      assert.deepEqual(await figures(shownOnProjectSql), oldOneOff);
    } finally {
      await q(`update project_indicators set on_website = true where project_id = $1 and metric_definition_id = $2`, [switched.project_id, switched.metric_definition_id]);
    }
  });

  test('a second run changes nothing', async () => {
    const beforeRun = { catalog: await catalog(), figures: await figures(shownOnProjectSql) };
    assert.equal(await runFile(), 'ok');
    assert.deepEqual(await catalog(), beforeRun.catalog);
    assert.deepEqual(await figures(shownOnProjectSql), beforeRun.figures);
  });

  test('an unticked indicator is hidden only by its row in the new table; a project_indicators row decides over it', async () => {
    const { project_id: p, metric_definition_id: m } = switched;
    // Ids from the database, as numbers: the helper takes trusted SQL, never input.
    const shownNow = async () => (await db.raw(`select ${shownOnProjectSql(String(Number(p)), String(Number(m)))} as shown`)).rows[0].shown;
    const pi = await db('project_indicators').where({ project_id: p, metric_definition_id: m }).first();
    try {
      // Ticked and on, with a stale "off" row the previous app could leave: shown.
      await db('project_indicator_website_off').insert({ project_id: p, metric_definition_id: m });
      assert.equal(await shownNow(), true);
      // Unticked (the previous app deletes the row): now the remembered Off decides.
      await db('project_indicators').where({ project_id: p, metric_definition_id: m }).del();
      assert.equal(await shownNow(), false);
      // Neither row: shown, as before §164.
      await db('project_indicator_website_off').where({ project_id: p, metric_definition_id: m }).del();
      assert.equal(await shownNow(), true);
    } finally {
      await db('project_indicator_website_off').where({ project_id: p, metric_definition_id: m }).del();
      if (!(await db('project_indicators').where({ project_id: p, metric_definition_id: m }).first())) await db('project_indicators').insert(pi);
    }
    assert.deepEqual(await figures(shownOnProjectSql), oldNone);
  });

  test('the app role can use the table; the reporting role can read it', async () => {
    const priv = async (role, p) => (await q(`select has_table_privilege($1, 'public.project_indicator_website_off', $2) as ok`, [role, p]))[0].ok;
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal(await priv('srca_app', p), true, p);
    assert.equal(await priv('srca_readonly', 'SELECT'), true);
    assert.equal(await priv('srca_readonly', 'INSERT'), false);
  });
});
