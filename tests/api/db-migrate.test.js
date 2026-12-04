// db-init --migrate (infra/DB_INIT.md, "Applying a migration").
//
// Every file in db/migrations/ must be shaped the way the runner runs it: one BEGIN and
// one COMMIT around everything, as srca_owner. The runner applies a file once, records
// it in schema_migrations, and refuses it the second time.
//
// The test database is built from the current db/schema.sql, which already contains
// everything the newest migrations add, so on it they must change nothing. "Newest" is
// every file with the newest date, in name order (2026-12-02, for example, has two: the
// redesign, and the team inbox that is applied only once the mailbox exists). The comparison covers
// columns, constraints, indexes, triggers, view and function definitions and every grant,
// so a difference between a migration and db/schema.sql in any of them fails here.
// That catches a migration whose change never made it into schema.sql (or the other
// way round). What the migration does to a database built from its starting commit was
// checked against a copy of that build (infra/DB_INIT.md, "How this was tested"); phase
// 9's grants-only migration is also applied here to the grants that build had.

// (At the time of writing the newest day is 2026-12-06, with one file,
// 2026-12-06-goal-progress-needs-entry.sql; the 2026-12-02 example above explains the
// rule. tests/api/adjustments-migration.test.js runs the 2026-12-05 file, then the later
// ones, on the state before it.)
//
// Why this matters tonight: production is changed only by running these migration files
// with scripts/db-init.mjs --migrate, while tests and new laptops build from
// db/schema.sql. If the two ever disagree, production and every test database differ
// silently. The catalog comparison is what proves they agree.
//
// Set-up: useTestDb() only (no app). The real scripts (db-init.mjs and db-migrate.mjs)
// are run as child processes with only the variables they read, using the local
// superuser in place of the RDS master user, and --no-tls, which db-init allows only
// for a database on this machine (so these tests skip themselves otherwise). A separate
// superuser client reads the catalog and is closed through registerTeardown. The tests
// in the second group run in order and share the schema_migrations table.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { DB_DIR, ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';
import { withoutOwnTransaction } from '../../scripts/lib/sqltx.mjs';

const DIR = path.join(DB_DIR, 'migrations');
const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const NEWEST = MIGRATIONS.at(-1);
/** Every file of the newest date, in name order. */
const NEWEST_DAY = MIGRATIONS.filter((f) => f.slice(0, 10) === NEWEST.slice(0, 10));
const esc = (f) => f.replace(/\./g, '\\.');
const read = (f) => readFileSync(path.join(DIR, f), 'utf8');

// Shape only, no database: a dated name, and exactly one BEGIN and one COMMIT with the
// whole file running as srca_owner, so a failure part-way rolls everything back.
describe('db/migrations files', () => {
  test('each is named by date and wrapped in one transaction as srca_owner', () => {
    assert.ok(MIGRATIONS.length >= 1, 'db/migrations has at least one file');
    for (const f of MIGRATIONS) {
      assert.match(f, /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.sql$/, f);
      const sql = read(f);
      const { opened, closed } = withoutOwnTransaction(sql, `migrations/${f}`);
      assert.deepEqual({ opened, closed }, { opened: 1, closed: 1 }, `${f}: one BEGIN and one COMMIT`);
      assert.match(sql, /^set local role srca_owner;$/m, `${f} runs as srca_owner`);
    }
  });
});

const { name, adminUrl } = await useTestDb();
const admin = new URL(adminUrl);
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(admin.hostname);
// The superuser of DB_ADMIN_URL stands in for the RDS master user. db-init reads only
// these variables (never .env).
const env = {
  PATH: process.env.PATH,
  DB_HOST: admin.hostname.replace(/^\[|\]$/g, ''),
  DB_PORT: admin.port || '5432',
  DB_NAME: name,
  SRCA_MASTER_USER: decodeURIComponent(admin.username),
  SRCA_MASTER_PASSWORD: decodeURIComponent(admin.password),
};
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const client = new pg.Client({ connectionString: target.toString() });
await client.connect();
registerTeardown(() => client.end()); // before the database is dropped

describe('db-init --migrate', () => {

  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/db-init.mjs', '--no-tls', ...args], { cwd: ROOT_DIR, env, encoding: 'utf8', timeout: 60_000 });

  // Columns, constraints, column and relation grants, indexes, triggers, view and
  // function definitions (with their grants) of everything except the runner's own table.
  // A sorted list of one-line descriptions of every column, constraint, grant, index,
  // trigger, view and function. Two equal lists mean two equal schemas.
  async function catalog() {
    const { rows } = await client.query(`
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
      select 'idx ' || indexname || ' ' || indexdef
        from pg_indexes where schemaname = 'public' and tablename <> 'schema_migrations'
      union all
      select 'trg ' || c.relname || '.' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
        from pg_trigger t join pg_class c on c.oid = t.tgrelid
       where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
      union all
      select 'view ' || c.relname || ' ' || pg_get_viewdef(c.oid)
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
      union all
      select 'fn ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) || ' ' || coalesce(p.proacl::text, 'default')
        from pg_proc p where p.pronamespace = 'public'::regnamespace
      union all
      select 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, 'default')
        from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'S') and c.relname not like 'schema_migrations%'
      order by 1`);
    return rows.map((r) => r.x);
  }

  test('applies the newest migrations once, changing nothing on a current build, and records them', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine; db-init allows --no-tls only for localhost');
    const before = await catalog();
    for (const f of NEWEST_DAY) {
      const first = run('--migrate', `db/migrations/${f}`);
      assert.equal(first.status, 0, first.stderr || first.stdout);
      assert.match(first.stdout, new RegExp(`Recorded ${esc(f)} in schema_migrations`));
      assert.match(first.stdout, /all owned by srca_owner/);
      assert.deepEqual(await catalog(), before, `db/schema.sql already holds what ${f} adds`);
    }

    const { rows } = await client.query('select name, sha256, applied_by from schema_migrations order by name');
    assert.deepEqual(
      rows,
      NEWEST_DAY.map((f) => ({ name: f, sha256: createHash('sha256').update(read(f)).digest('hex'), applied_by: env.SRCA_MASTER_USER })),
    );
    const owner = await client.query(`select pg_get_userbyid(relowner) as o from pg_class where oid = 'public.schema_migrations'::regclass`);
    assert.equal(owner.rows[0].o, 'srca_owner');
    const rights = await client.query(`
      select has_table_privilege('srca_app', 'public.schema_migrations', 'SELECT') as app_read,
             has_table_privilege('srca_app', 'public.schema_migrations', 'INSERT') as app_write,
             has_table_privilege('srca_readonly', 'public.schema_migrations', 'SELECT') as readonly_read`);
    assert.deepEqual(rights.rows[0], { app_read: false, app_write: false, readonly_read: true });

    const check = run('--check');
    assert.equal(check.status, 0, check.stderr);
    for (const f of NEWEST_DAY) assert.match(check.stdout, new RegExp(`Migrations applied: .*${esc(f)}`));
  });

  test('refuses the same file a second time and changes nothing', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const again = run('--migrate', `db/migrations/${NEWEST}`);
    assert.equal(again.status, 2, again.stderr || again.stdout);
    assert.match(again.stderr, /already applied/);
    assert.match(again.stderr, /Nothing was run and nothing was changed/);
    const { rows } = await client.query('select count(*)::int as n from schema_migrations');
    assert.equal(rows[0].n, NEWEST_DAY.length);
  });

  // 2026-12-01-website-image-framing.sql sets no lock_timeout of its own. While another
  // session holds even a read lock on media, its ALTER TABLE media would wait without end
  // (and every later read of media behind it): the runner's own 5 s limit ends it. The
  // notices of the statements before it (content_versions' columns are already there)
  // are printed. Nothing is recorded, so the db:migrate test below still finds it pending.
  test('waits at most 5 s for a lock, changes and records nothing then, and prints the file\'s notices', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const FILE = '2026-12-01-website-image-framing.sql';
    assert.doesNotMatch(read(FILE), /lock_timeout/, `${FILE} sets no lock_timeout of its own (else this test proves nothing)`);
    const before = await catalog();
    await client.query('begin');
    let res;
    let secs;
    try {
      await client.query('lock table media in access share mode');
      const started = Date.now();
      res = run('--migrate', `db/migrations/${FILE}`);
      secs = (Date.now() - started) / 1000;
    } finally {
      await client.query('rollback');
    }
    assert.equal(res.status, 1, `exit 1, not stuck until the test's timeout: ${res.stderr || res.stdout}`);
    assert.ok(secs >= 4 && secs < 30, `gave up after about 5 s (${secs} s)`);
    assert.match(res.stderr, /lock timeout/);
    assert.match(res.stderr, /idle in transaction/);
    assert.match(res.stderr, /Nothing was changed in the database/);
    assert.match(res.stdout, /NOTICE: column "focal_x" of relation "content_versions" already exists, skipping/);
    const { rows } = await client.query('select count(*)::int as n from schema_migrations where name = $1', [FILE]);
    assert.equal(rows[0].n, 0, 'not recorded');
    assert.deepEqual(await catalog(), before);
  });

  // npm run db:migrate (scripts/db-migrate.mjs): the local way to bring a database up
  // to date. Every file must be safe on a database that already has its changes, so on
  // this current build each pending file is applied, changes nothing, and is recorded.
  test('db:migrate applies every pending file in order, changing nothing on a current build, then says it is up to date', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const before = await catalog();
    const local = (...args) =>
      spawnSync(process.execPath, ['scripts/db-migrate.mjs', ...args], {
        cwd: ROOT_DIR,
        env: { PATH: process.env.PATH, NODE_ENV: 'test', DB_ADMIN_URL: adminUrl, DB_NAME: name },
        encoding: 'utf8',
        timeout: 120_000,
      });
    const check = local('--check');
    assert.equal(check.status, 0, check.stderr || check.stdout);
    for (const f of MIGRATIONS.filter((m) => !NEWEST_DAY.includes(m))) assert.match(check.stdout, new RegExp(`pending +${esc(f)}`));
    for (const f of NEWEST_DAY) assert.match(check.stdout, new RegExp(`applied +${esc(f)}`));
    // An older file may replace a view that a newer one changes again (2026-12-02 replaces
    // v_public_metrics and v_project_goal_progress, which 2026-12-04-final-polish.sql
    // widens for example projects). Every real database applies the files in date order,
    // so the newest day's records are removed here and db:migrate runs them last again.
    await client.query('delete from schema_migrations where name = any($1)', [NEWEST_DAY]);
    const out = local();
    assert.equal(out.status, 0, out.stderr || out.stdout);
    assert.deepEqual(await catalog(), before, 'every migration is already in db/schema.sql');
    const { rows } = await client.query('select name from schema_migrations order by name');
    assert.deepEqual(rows.map((r) => r.name), MIGRATIONS);
    assert.match(local().stdout, /Up to date: nothing to apply\./);
    const prod = spawnSync(process.execPath, ['scripts/db-migrate.mjs'], { cwd: ROOT_DIR, env: { PATH: process.env.PATH, NODE_ENV: 'production', DB_ADMIN_URL: adminUrl, DB_NAME: name }, encoding: 'utf8' });
    assert.equal(prod.status, 1);
    assert.match(prod.stderr, /Refusing to run with NODE_ENV=production/);
  });

  // Phase 9's migration on the grants production was built with (4af5c83): db/schema.sql
  // then gave srca_app writes on "all tables", views included, and took them back from a
  // list of nine views that missed the two pillar views. Production applied the file on
  // 2026-12-01; here the runner applies it to those grants as it did there. The
  // db:migrate test above recorded every file, so this file's record is removed first.
  // It runs after that test, which expects every file but the newest day's to be pending. The check is the first query of docs/DB_ROLES.md, "Checking a live database",
  // read from the document itself.
  test('2026-12-01-p9-view-grants.sql takes back the writes the old named-list revoke left on two views', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const FILE = '2026-12-01-p9-view-grants.sql';
    assert.ok(MIGRATIONS.includes(FILE), `${FILE} is in db/migrations/`);
    const doc = readFileSync(path.join(ROOT_DIR, 'docs', 'DB_ROLES.md'), 'utf8');
    const section = doc.split(/^## Checking a live database$/m)[1];
    assert.ok(section, 'docs/DB_ROLES.md has "Checking a live database"');
    const sqlBlock = /```sql\n([\s\S]*?)```/.exec(section)?.[1];
    assert.ok(sqlBlock, 'that section has an sql block');
    const viewsAppCanWrite = sqlBlock.split(';')[0];
    assert.match(viewsAppCanWrite, /relkind = 'v'/, 'the first query is the one about views');
    const writable = async () => (await client.query(viewsAppCanWrite)).rows.map((r) => r.relname).sort();

    const fresh = await catalog();
    assert.deepEqual(await writable(), [], 'a current build has no writable view');
    await client.query(`
      begin;
      set local role srca_owner;
      do $$
      declare v record;
      begin
        for v in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'v' loop
          execute format('grant insert, update, delete on %I to srca_app', v.relname);
        end loop;
      end;
      $$;
      revoke insert, update, delete on
        v_checkins, v_project_progress, v_public_metrics, v_public_metric_entries,
        v_public_results, v_project_results, v_business_figures, v_media_public_usable,
        v_project_latest_photo
      from srca_app;
      -- Views added after 4af5c83 (the redesign's v_project_goal_progress) did not exist
      -- then, so they had no grant to take back.
      revoke insert, update, delete on v_project_goal_progress from srca_app;
      commit;`);
    assert.deepEqual(await writable(), ['v_pillar_metric_entries', 'v_pillar_results'], 'the 4af5c83 grants');
    await client.query('delete from schema_migrations where name = $1', [FILE]);

    const res = run('--migrate', `db/migrations/${FILE}`);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, new RegExp(`Recorded ${FILE.replace(/\./g, '\\.')} in schema_migrations`));
    assert.deepEqual(await writable(), [], 'DB_ROLES.md: the first query returns no rows');
    assert.deepEqual(await catalog(), fresh, 'the grants are a fresh build\'s again');
    const { rows: reads } = await client.query(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'v'
         and not (has_table_privilege('srca_app', c.oid, 'SELECT') and has_table_privilege('srca_readonly', c.oid, 'SELECT'))`);
    assert.deepEqual(reads, [], 'both roles still read every view');
    const { rows } = await client.query('select sha256 from schema_migrations where name = $1', [FILE]);
    assert.deepEqual(rows, [{ sha256: createHash('sha256').update(read(FILE)).digest('hex') }]);
  });

  // The runner refuses anything that is not a migration file, so a typo can never run
  // db/schema.sql (which would try to create everything again) against production.
  test('accepts only files in db/migrations/', () => {
    const outside = run('--migrate', 'db/schema.sql');
    assert.equal(outside.status, 1);
    assert.match(outside.stderr, /is not in db\/migrations\//);
    const missing = run('--migrate', 'db/migrations/2099-01-01-nothing.sql');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /not found/);
    const twoModes = run('--check', '--migrate', `db/migrations/${NEWEST}`);
    assert.equal(twoModes.status, 1);
    assert.match(twoModes.stderr, /Choose one mode/);
  });
});
