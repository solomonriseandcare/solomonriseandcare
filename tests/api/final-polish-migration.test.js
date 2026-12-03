// db/migrations/2026-12-04-final-polish.sql on a database put back into the state before
// it (FINAL_POLISH_PROMPT.md D10): the example build (seed-demo.sql) with every column,
// table, trigger and function the file adds taken away, the old CHECK
// field_reports_no_self_approval and email_log's three statuses back, the views as they
// were at 13156e9 (tests/fixtures/pre-final-polish-views.sql), and rows the data steps
// must change. The file runs as psql would run it (the whole file, its own BEGIN/COMMIT,
// as srca_owner), then again: the second run must change nothing. The result must equal
// a fresh build of db/schema.sql (columns, constraints, indexes, triggers, views,
// functions and grants). Also: the lock timeout is the file's first statement, and the
// trigger's behaviour after the migration (tests/api/db-public-views.test.js has the rest).
//
// How it sets up: this file does not start the app. useTestDb() builds its own
// database from schema, seed and the example build (seed-demo.sql), which is the state
// after the migration. before() records that state's catalog (catalog(): columns,
// constraints, indexes, triggers, views, functions, grants), then preMigrationState()
// takes away everything the migration adds and puts back what it changed, and inserts
// the rows its data steps must fix. The tests then run the migration file through a
// superuser connection exactly as psql would and compare the catalog with the fresh
// build. The tests run in order and share that one database.
// Why it matters: production is upgraded by running this file on a database full of
// real data. If the migrated database differs in any way from a fresh build, the code
// (tested against fresh builds) would meet a schema it was never tested on.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { DB_DIR, ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';
import { topLevelStatements } from '../../scripts/lib/sqltx.mjs';

const FILE_NAME = '2026-12-04-final-polish.sql';
const FILE = readFileSync(path.join(DB_DIR, 'migrations', FILE_NAME), 'utf8');
const OLD_VIEWS = readFileSync(path.join(ROOT_DIR, 'tests', 'fixtures', 'pre-final-polish-views.sql'), 'utf8');

const { name, adminUrl } = await useTestDb({ files: ['seed-demo.sql'] });
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const su = new pg.Client({ connectionString: target.toString() });
await su.connect();
registerTeardown(() => su.end());
// Read through the superuser connection.
const q = async (sql, params) => (await su.query(sql, params)).rows;

// The exact wording of two old CRM notes the data step must recognise and flag as
// board_only.
const BOARD_NOTE = 'University board: Ana Admin approved the application from “Team” for “Problem”. The lead contact was emailed a new link to the team’s page.';
const PORTAL_NOTE = 'Sent by the team: applied to the open problem “Clean water” (application #12).';
const fx = {};

/** The catalog db-migrate.test.js compares, ACL items sorted (their order is not meaningful). */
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

// Undo the migration: drop what it adds, restore the old views, CHECK and email_log
// statuses, and insert the rows its data steps must change (fx keeps their ids).
async function preMigrationState() {
  await q(`
    drop view v_project_goal_progress, v_project_latest_photo, v_media_public_usable, v_business_figures,
              v_pillar_results, v_pillar_metric_entries, v_project_results, v_public_results,
              v_public_metric_entries, v_public_metrics, v_project_progress, v_checkins;
    drop function srca_show_example_projects();
    drop trigger field_reports_self_approval_admin_only on field_reports;
    drop function field_reports_self_approval_admin_only();
    alter table field_reports add constraint field_reports_no_self_approval
      check (status <> 'approved' or reviewed_by is distinct from submitted_by);
    drop table field_help_reply_drafts, project_followers, email_suppressions, ai_requests, quarterly_reports, share_click_counts;
    alter table projects drop column is_draft, drop column deleted_at, drop column deleted_by,
      drop column deleted_was_published, drop column deleted_pin_id;
    alter table inquiries drop column archived_at, drop column archived_by, drop column project_updates_opt_in;
    alter table crm_records drop column archived_at, drop column archived_by;
    alter table crm_contacts drop column newsletter_opt_in_source, drop column newsletter_opt_in_by;
    alter table crm_notes drop column board_only;
    alter table field_help_messages drop column read_at, drop column read_by, drop column pinned_at, drop column pinned_by;
    alter table email_log drop constraint email_log_status_check;
    alter table email_log add constraint email_log_status_check check (status in ('logged', 'sent', 'failed'));
    delete from settings where key = 'show_example_projects';
    alter table public_documents drop column description, drop column document_date, drop column period_year, drop column sort_order;
    alter table public_documents drop constraint public_documents_category_check;
    alter table public_documents add constraint public_documents_category_check
      check (category in ('where_the_money_goes', 'annual_report', 'governance', 'legal', 'policy'));
  `);
  // The views as they were, owned by srca_owner like the rest, and srca_app's writes on
  // them taken back as db/schema.sql's loop did.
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
    grant select on v_checkins, v_project_progress, v_public_metrics, v_public_metric_entries, v_public_results,
      v_project_results, v_pillar_metric_entries, v_pillar_results, v_business_figures, v_media_public_usable,
      v_project_latest_photo, v_project_goal_progress to srca_app, srca_readonly;`);

  // Rows the data steps change: an opted-in contact (it ticked the box), a board decision
  // note and a portal note, an ordinary system note, and an answered help message.
  const [rec] = await q(`insert into crm_records (display_name, record_kind, relationship_type, country_code) values ('Polish migration', 'individual', 'donor', 'US') returning id`);
  const [opted] = await q(
    `insert into crm_contacts (record_id, name, email, is_primary, newsletter_opt_in, newsletter_opt_in_at) values ($1, 'Opted', $2, true, true, now()) returning id`,
    [rec.id, `opted-${randomUUID().slice(0, 6)}@example.org`],
  );
  const [notOpted] = await q(`insert into crm_contacts (record_id, name, email) values ($1, 'Not opted', $2) returning id`, [rec.id, `no-${randomUUID().slice(0, 6)}@example.org`]);
  fx.opted = opted.id;
  fx.notOpted = notOpted.id;
  const note = async (body, kind = 'system') => (await q(`insert into crm_notes (record_id, kind, body) values ($1, $2, $3) returning id`, [rec.id, kind, body]))[0].id;
  fx.boardNote = await note(BOARD_NOTE);
  fx.portalNote = await note(PORTAL_NOTE);
  fx.plainNote = await note('Marked as spam by the filter.');
  fx.staffNote = await note('University board: a staff note that only looks like one.', 'note');

  // R-DOCS: a published document from before, with none of the new fields.
  fx.pdf = (
    await q(
      `insert into media (kind, mime_type, byte_size, sha256, people_in_photo, review_status) values ('document', 'application/pdf', 1000, $1, 'none', 'approved') returning id`,
      [randomUUID().replace(/-/g, '').padEnd(64, '0')],
    )
  )[0].id;
  fx.doc = (
    await q(`insert into public_documents (title, category, media_id, period_label, is_published, published_at) values ('Where the money went 2025', 'where_the_money_goes', $1, '2025', true, now()) returning id`, [fx.pdf])
  )[0].id;

  const [u] = await q(`select id from users order by id limit 1`);
  fx.user = u.id;
  fx.answered = randomUUID();
  fx.unanswered = randomUUID();
  await q(
    `insert into field_help_messages (id, user_id, message, status, answered_by, answered_at, device_created_at, client_app_version)
     values ($1, $3, 'Help please', 'answered', $3, '2026-11-20T10:00:00Z', now(), 'test'),
            ($2, $3, 'Help again', 'new', null, null, now(), 'test')`,
    [fx.answered, fx.unanswered, u.id],
  );
}

// The files dated after this one, in name order (2026-12-05-adjustments-removals.sql
// replaces some of the same views again). db/schema.sql is the state after all of them,
// so each run applies this file and then those, as every real database applies them.
const LATER = readdirSync(path.join(DB_DIR, 'migrations'))
  .filter((f) => f.endsWith('.sql') && f > FILE_NAME)
  .sort()
  .map((f) => readFileSync(path.join(DB_DIR, 'migrations', f), 'utf8'));

/** Run the whole file as psql does (its BEGIN/COMMIT, SET LOCAL ROLE srca_owner), then the later files. */
const migrate = async () => {
  await su.query(FILE);
  for (const later of LATER) await su.query(later);
};

// The rows the data steps touch, read the same way before and after each run, so a
// second run can be shown to change nothing.
const dataSnapshot = async () => ({
  settings: await q(`select key, value from settings order by key`),
  contacts: await q(`select id, newsletter_opt_in_source from crm_contacts where id = any($1) order by id`, [[fx.opted, fx.notOpted]]),
  notes: await q(`select id, board_only from crm_notes where id = any($1) order by id`, [[fx.boardNote, fx.portalNote, fx.plainNote, fx.staffNote]]),
  help: await q(`select id, read_at from field_help_messages where id = any($1) order by id`, [[fx.answered, fx.unanswered]]),
  projects: await q(`select id, is_draft, deleted_at from projects order by id`),
  documents: await q(`select id, category, description, document_date, period_year, sort_order from public_documents order by id`),
});

let fresh;
before(async () => {
  fresh = await catalog();
  await preMigrationState();
});

describe(FILE_NAME, () => {
  test('its first statement after BEGIN is set local lock_timeout = \'2s\' (call 30), and it runs as srca_owner', () => {
    const statements = topLevelStatements(FILE, FILE_NAME)
      .map(({ start, end }) => FILE.slice(start, end).replace(/--[^\n]*/g, '').trim())
      .filter(Boolean);
    assert.match(statements[0], /^begin$/i);
    assert.equal(statements[1], "set local lock_timeout = '2s'");
    assert.equal(statements[2], 'set local role srca_owner');
    assert.match(statements.at(-1), /^commit$/i);
  });

  test('the pre-polish state is what the old app had', async () => {
    assert.notDeepEqual(await catalog(), fresh);
    assert.equal((await q(`select 1 from pg_constraint where conname = 'field_reports_no_self_approval'`)).length, 1);
    assert.equal((await q(`select to_regclass('public.project_followers') as t`))[0].t, null);
  });

  test('runs on it, and the result is a fresh build of db/schema.sql', async () => {
    await migrate();
    assert.deepEqual(await catalog(), fresh);
  });

  test('the data steps: news consent source, board notes, read help messages, the settings row', async () => {
    const s = await dataSnapshot();
    assert.deepEqual(
      s.contacts.map((c) => [Number(c.id), c.newsletter_opt_in_source]),
      [[Number(fx.opted), 'form'], [Number(fx.notOpted), null]],
    );
    const notes = Object.fromEntries(s.notes.map((n) => [n.id, n.board_only]));
    assert.equal(notes[fx.boardNote], true, 'a board decision note');
    assert.equal(notes[fx.portalNote], true, 'a portal note');
    assert.equal(notes[fx.plainNote], false);
    assert.equal(notes[fx.staffNote], false, 'a staff note is never a board note');
    const help = Object.fromEntries(s.help.map((h) => [h.id, h.read_at]));
    assert.equal(help[fx.answered].toISOString(), '2026-11-20T10:00:00.000Z');
    assert.equal(help[fx.unanswered], null);
    assert.deepEqual(s.settings.find((r) => r.key === 'show_example_projects'), { key: 'show_example_projects', value: false });
    assert.ok(s.projects.every((p) => p.is_draft === false && p.deleted_at === null), 'every existing project stays live');
  });

  test('a second run changes nothing (and an admin’s own choice of the switch is kept)', async () => {
    await q(`update settings set value = 'true' where key = 'show_example_projects'`);
    const before = { catalog: await catalog(), data: await dataSnapshot() };
    await migrate();
    assert.deepEqual(await catalog(), before.catalog);
    assert.deepEqual(await dataSnapshot(), before.data);
    await q(`update settings set value = 'false' where key = 'show_example_projects'`);
  });

  test('after it, an admin may approve their own entry and nobody else may (as srca_app)', async () => {
    const [project] = await q(`select id from projects order by id limit 1`);
    const mk = async (roleKey) => {
      const [u] = await q(`insert into users (email, status) values ($1, 'invited') returning id`, [`m-${randomUUID().slice(0, 6)}@example.org`]);
      await q(`insert into user_roles (user_id, role_id) select $1, id from roles where key = $2`, [u.id, roleKey]);
      return u.id;
    };
    const admin = await mk('admin');
    const editor = await mk('editor');
    const approveOwn = async (who) => {
      await su.query('begin');
      try {
        await su.query('set local role srca_app');
        const [r] = await q(
          `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, client_app_version)
           values ($1, 'visit', $2, now(), current_date, 'skipped', 'test') returning id`,
          [project.id, who],
        );
        await q(`update field_reports set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`, [r.id, who]);
        return 'approved';
      } catch (err) {
        return `${err.code} ${err.constraint}`;
      } finally {
        await su.query('rollback');
      }
    };
    assert.equal(await approveOwn(admin), 'approved');
    assert.equal(await approveOwn(editor), '23514 field_reports_self_approval_admin_only');
  });

  test('R-DOCS: the existing document stays valid; the two new kinds, the description, the year and the place in its group', async () => {
    const [doc] = await q(`select category, description, document_date, period_year, sort_order from public_documents where id = $1`, [fx.doc]);
    assert.deepEqual(doc, { category: 'where_the_money_goes', description: null, document_date: null, period_year: null, sort_order: 0 });
    const add = (fields) =>
      su
        .query(
          `insert into public_documents (title, category, media_id, description, period_year) values ('T', $1, $2, $3, $4) returning sort_order`,
          [fields.category ?? 'annual_report', fx.pdf, fields.description ?? null, fields.period_year ?? null],
        )
        .then((r) => ({ ok: true, sortOrder: r.rows[0].sort_order }))
        .catch((err) => ({ ok: false, constraint: err.constraint }));
    assert.deepEqual(await add({ category: 'financial_statement', description: 'Audited by a registered firm.', period_year: 2026 }), { ok: true, sortOrder: 0 });
    assert.equal((await add({ category: 'donor_report' })).ok, true);
    assert.deepEqual(await add({ category: 'brochure' }), { ok: false, constraint: 'public_documents_category_check' });
    assert.deepEqual(await add({ description: '' }), { ok: false, constraint: 'public_documents_description_check' });
    assert.deepEqual(await add({ description: 'x'.repeat(301) }), { ok: false, constraint: 'public_documents_description_check' });
    assert.equal((await add({ description: 'x'.repeat(300) })).ok, true);
    assert.deepEqual(await add({ period_year: 1899 }), { ok: false, constraint: 'public_documents_period_year_check' });
    await q(`delete from public_documents where id <> $1 and title = 'T'`, [fx.doc]);
  });

  test('it approves nothing: no existing entry becomes self-approved', async () => {
    const [row] = await q(`select count(*)::int as n from field_reports where status = 'approved' and reviewed_by = submitted_by`);
    assert.equal(row.n, 0);
  });
});
