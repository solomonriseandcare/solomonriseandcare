// Database roles and grants (§5.4, §15 "append-only at the database level", §18 IS 404
// least privilege). Every claim in docs/DB_ROLES.md is checked here against a database
// built the way production is (db/roles.sql → schema.sql → seed.sql, as srca_owner):
// the catalog answers (has_table_privilege, has_column_privilege, …) and, for the
// refusals that matter, a real statement run as the role that must be refused. The
// rights on schema_migrations, which exists only on a database changed with db-init
// --migrate (production), are checked in db-migrate.test.js.
//
// srca_app statements run on the app's own pool, so they prove what the deployed login
// can do. srca_readonly is NOLOGIN, so its statements run on a superuser connection
// under SET LOCAL ROLE inside a transaction that is always rolled back.
//
// Tables, views and columns are read from the catalog, not listed here, so a table or
// view added later is checked without editing this file. The exceptions (what
// srca_readonly may not read) are listed, and the test fails if the database withholds
// anything else, so DB_ROLES.md and the grants change together.

// The three roles, in one line each: srca_owner owns every object and cannot log in
// (migrations run as it); srca_app is the only login, the one the web app uses, with
// read and write on data but no DDL and no way to rewrite audit_log; srca_readonly is
// for reporting tools, reads almost everything but never credentials, and cannot log
// in by itself.
//
// Set-up: createTestApp() builds the database and connects the app's pool as srca_app.
// A second, superuser connection (`su`, from DB_ADMIN_URL) reads the catalog and plays
// srca_readonly; it is closed through registerTeardown so it ends before the database
// is dropped. Every probe that tries a write runs in a transaction that is rolled back,
// so nothing a test attempts can stick. A red test here usually means db/roles.sql or a
// migration's GRANT lines changed without docs/DB_ROLES.md (or the other way round).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { registerTeardown } from '../helpers/testDb.js';

const { db, dbName } = await createTestApp();

const adminUrl = new URL(process.env.DB_ADMIN_URL);
adminUrl.pathname = `/${dbName}`;
const su = new pg.Client({ connectionString: adminUrl.toString(), application_name: 'srca-test-db-roles' });
await su.connect();
// Before the test database is dropped (a plain after() would run after the drop).
registerTeardown(() => su.end());

/** Superuser query (catalog reads). */
const q = async (sql, params = []) => (await su.query(sql, params)).rows;

/**
 * Run statements as `role` in a transaction that is always rolled back.
 * @returns {Promise<{ok: true, rows: object[]} | {ok: false, code: string, message: string}>}
 */
async function asRole(role, sql, params = []) {
  await su.query('begin');
  try {
    await su.query(`set local role ${su.escapeIdentifier(role)}`);
    const res = await su.query(sql, params);
    return { ok: true, rows: res.rows };
  } catch (err) {
    return { ok: false, code: err.code, message: err.message };
  } finally {
    await su.query('rollback');
  }
}

/** Run a statement as srca_app on the app's own connection, rolled back. */
async function asApp(sql, params = []) {
  try {
    await db.transaction(async (trx) => {
      await trx.raw(sql, params);
      throw Object.assign(new Error('rollback'), { code: 'ROLLBACK_OK' });
    });
  } catch (err) {
    if (err.code === 'ROLLBACK_OK') return { ok: true };
    return { ok: false, code: err.code, message: err.message };
  }
  return { ok: true };
}

// Postgres's error code for "permission denied": the refusal must come from the grants,
// not from some other error that would also make the statement fail.
const INSUFFICIENT_PRIVILEGE = '42501';
const ident = (name) => su.escapeIdentifier(name);

// What srca_readonly may not read (docs/DB_ROLES.md). Whole tables:
const READONLY_NO_TABLE = ['media_blobs', 'mfa_recovery_codes', 'session'];
// Tables it reads only through column grants, with the columns it may not read:
const READONLY_HIDDEN_COLUMNS = {
  applications: ['access_token_hash'],
  invites: ['token_hash'],
  users: ['mfa_enabled', 'mfa_last_step', 'mfa_secret_enc', 'password_hash'],
};
// A column whose name says it holds a credential must be one srca_readonly can't read,
// wherever it is added later (ip_hash is a salted hash kept for abuse checks, §15, not
// a credential).
const CREDENTIAL_COLUMN = /(password|secret|token_hash|code_hash|_enc$)/;

// Every table, view and sequence in public, read once at load (extension-owned objects
// are left out). The tests below loop over these lists, so new objects are covered
// automatically.
const relations = await q(
  `select c.relname as name, c.relkind as kind, pg_get_userbyid(c.relowner) as owner
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S')
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    order by c.relname`,
);
const tables = relations.filter((r) => r.kind === 'r' || r.kind === 'p').map((r) => r.name);
const views = relations.filter((r) => r.kind === 'v' || r.kind === 'm').map((r) => r.name);
const sequences = relations.filter((r) => r.kind === 'S').map((r) => r.name);

// Guards against a vacuous pass: if the catalog query found nothing, every "no table
// breaks the rule" check below would succeed.
describe('the catalog this test reads', () => {
  test('finds the schema (so an empty list can never pass)', () => {
    assert.ok(tables.length >= 60, `tables: ${tables.length}`);
    assert.ok(views.length >= 10, `views: ${views.length}`);
    assert.ok(sequences.length >= 30, `sequences: ${sequences.length}`);
    for (const t of ['audit_log', 'users', 'media_blobs', 'session']) assert.ok(tables.includes(t), t);
  });

  test('the app connects as srca_app (§5.4 "The app connects only as srca_app")', async () => {
    const { rows } = await db.raw('select current_user as me, session_user as login');
    assert.deepEqual(rows[0], { me: 'srca_app', login: 'srca_app' });
  });
});

describe('roles', () => {
  test('srca_owner and srca_readonly cannot log in; srca_app can; none has special powers', async () => {
    const rows = await q(
      `select rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
         from pg_roles where rolname in ('srca_owner', 'srca_app', 'srca_readonly') order by rolname`,
    );
    assert.deepEqual(
      rows.map((r) => [r.rolname, r.rolcanlogin]),
      [
        ['srca_app', true],
        ['srca_owner', false],
        ['srca_readonly', false],
      ],
    );
    for (const r of rows) {
      assert.deepEqual([r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls], [false, false, false, false, false], r.rolname);
    }
  });

  test('srca_app and srca_readonly belong to no other role', async () => {
    const rows = await q(
      `select pg_get_userbyid(member) as member, pg_get_userbyid(roleid) as role from pg_auth_members
        where pg_get_userbyid(member) in ('srca_app', 'srca_readonly')`,
    );
    assert.deepEqual(rows, []);
  });

  test('srca_owner owns the database and every table, view, sequence and function; srca_app owns nothing', async () => {
    const [{ owner }] = await q('select pg_get_userbyid(datdba) as owner from pg_database where datname = current_database()');
    assert.equal(owner, 'srca_owner');
    const notOwned = relations.filter((r) => r.owner !== 'srca_owner').map((r) => `${r.name} (${r.owner})`);
    assert.deepEqual(notOwned, []);
    const fns = await q(
      `select p.proname, pg_get_userbyid(p.proowner) as owner from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`,
    );
    assert.ok(fns.length >= 3);
    assert.deepEqual(fns.filter((f) => f.owner !== 'srca_owner'), []);
    const [{ n }] = await q(`select count(*)::int as n from pg_class where relowner = 'srca_app'::regrole`);
    assert.equal(n, 0);
  });
});

describe('database and schema', () => {
  test('only srca_app and srca_readonly may connect (besides the owner); nobody else, and neither may create anything', async () => {
    const [{ acl }] = await q('select datacl::text[] as acl from pg_database where datname = current_database()');
    // PUBLIC's default CONNECT and TEMP are revoked: no entry starts with "=".
    assert.ok(!acl.some((e) => e.startsWith('=')), `PUBLIC has no rights on the database: ${acl}`);
    for (const role of ['srca_app', 'srca_readonly']) {
      const [r] = await q(
        `select has_database_privilege($1, current_database(), 'CONNECT') as connect,
                has_database_privilege($1, current_database(), 'CREATE') as "create",
                has_database_privilege($1, current_database(), 'TEMP') as temp,
                has_schema_privilege($1, 'public', 'USAGE') as usage,
                has_schema_privilege($1, 'public', 'CREATE') as schema_create`,
        [role],
      );
      assert.deepEqual(r, { connect: true, create: false, temp: false, usage: true, schema_create: false }, role);
    }
  });

  test('PUBLIC may not create in schema public', async () => {
    const [{ acl }] = await q(`select nspacl::text[] as acl from pg_namespace where nspname = 'public'`);
    const pub = acl.find((e) => e.startsWith('='));
    assert.ok(!pub || !/^=[^/]*C/.test(pub), `PUBLIC entry: ${pub}`);
  });
});

// The app's login: full data rights except on audit_log (insert and read only), no
// TRUNCATE, REFERENCES or TRIGGER, read-only views, no DDL, and no setval on sequences.
// Each important refusal is proved twice: in the catalog and by running the statement.
describe('srca_app (§5.4)', () => {
  const priv = (t, p) => q('select has_table_privilege($1, $2, $3) as ok', ['srca_app', `public.${ident(t)}`, p]).then((r) => r[0].ok);

  test('SELECT, INSERT, UPDATE and DELETE on every table except audit_log', async () => {
    const missing = [];
    for (const t of tables.filter((x) => x !== 'audit_log')) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) if (!(await priv(t, p))) missing.push(`${p} ${t}`);
    }
    assert.deepEqual(missing, []);
  });

  test('audit_log: SELECT and INSERT only (§15)', async () => {
    assert.deepEqual(
      await Promise.all(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].map((p) => priv('audit_log', p))),
      [true, true, false, false, false],
    );
  });

  test('audit_log really is append-only: UPDATE, DELETE and TRUNCATE are refused', async () => {
    // INSERT is allowed, so the row to attack is made by the app's own login.
    const [{ id }] = await db('audit_log').insert({ actor_label: 'system', action: 'test.db_roles', entity_type: 'test', entity_id: 'x' }).returning('id');
    for (const sql of [
      'update audit_log set reason = ? where id = ?',
      'delete from audit_log where id = ?',
      'truncate audit_log',
    ]) {
      const params = sql.startsWith('update') ? ['rewritten', id] : sql.startsWith('delete') ? [id] : [];
      const res = await asApp(sql, params);
      assert.equal(res.code, INSUFFICIENT_PRIVILEGE, `${sql}: ${res.message ?? 'allowed'}`);
    }
    const row = await db('audit_log').where({ id }).first('reason');
    assert.equal(row.reason, null, 'the row is unchanged');
  });

  test('no TRUNCATE, REFERENCES or TRIGGER on any table', async () => {
    const extra = [];
    for (const t of tables) for (const p of ['TRUNCATE', 'REFERENCES', 'TRIGGER']) if (await priv(t, p)) extra.push(`${p} ${t}`);
    assert.deepEqual(extra, []);
  });

  test('views are read-only: SELECT, and no INSERT, UPDATE or DELETE on any of them', async () => {
    const wrong = [];
    for (const v of views) {
      if (!(await priv(v, 'SELECT'))) wrong.push(`no SELECT ${v}`);
      for (const p of ['INSERT', 'UPDATE', 'DELETE']) if (await priv(v, p)) wrong.push(`${p} ${v}`);
    }
    assert.deepEqual(wrong, []);
  });

  test('writing to any v_* view is refused; an auto-updatable view refuses it for lack of privilege', async () => {
    const updatable = new Set(
      (await q(`select table_name from information_schema.views where table_schema = 'public' and is_insertable_into = 'YES'`)).map((r) => r.table_name),
    );
    assert.ok(updatable.has('v_media_public_usable'), 'at least one view would accept writes without the revoke');
    const allowed = [];
    for (const v of views) {
      const [{ column_name: col }] = await q(
        `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position limit 1`,
        [v],
      );
      for (const sql of [
        `insert into ${ident(v)} default values`,
        `update ${ident(v)} set ${ident(col)} = ${ident(col)} where false`,
        `delete from ${ident(v)} where false`,
      ]) {
        const res = await asApp(sql);
        // A view that isn't auto-updatable is refused by Postgres itself (55000) before
        // privileges are checked; one that is must be refused by the missing grant.
        if (res.ok) allowed.push(sql);
        else if (updatable.has(v)) assert.equal(res.code, INSUFFICIENT_PRIVILEGE, `${sql}: ${res.message}`);
      }
    }
    assert.deepEqual(allowed, []);
  });

  test('no DDL: creating or altering anything is refused', async () => {
    for (const sql of [
      'create table zz_p9_probe (id int)',
      'create temporary table zz_p9_probe (id int)',
      'create view zz_p9_probe as select 1 as x',
      `create function zz_p9_probe() returns int language sql as 'select 1'`,
      'create schema zz_p9_probe',
      'alter table users add column zz_p9_probe int',
      'drop table holidays',
      'create index zz_p9_probe on holidays (name)',
    ]) {
      const res = await asApp(sql);
      assert.equal(res.code, INSUFFICIENT_PRIVILEGE, `${sql}: ${res.message ?? 'allowed'}`);
    }
  });

  test('sequences: USAGE and SELECT, never UPDATE (no setval)', async () => {
    const wrong = [];
    for (const s of sequences) {
      const [r] = await q(
        `select has_sequence_privilege('srca_app', $1, 'USAGE') as u, has_sequence_privilege('srca_app', $1, 'SELECT') as s,
                has_sequence_privilege('srca_app', $1, 'UPDATE') as w`,
        [`public.${ident(s)}`],
      );
      if (!r.u || !r.s || r.w) wrong.push(s);
    }
    assert.deepEqual(wrong, []);
  });

  test('only the app may merge two contacts (srca_crm_merge, 2026-12-02 redesign)', async () => {
    const fn = 'public.srca_crm_merge(bigint, bigint, bigint)';
    const rows = await q(
      `select r as role, has_function_privilege(r, $1, 'EXECUTE') as ok from unnest(array['srca_app', 'srca_readonly']) as r`,
      [fn],
    );
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.role, r.ok])), { srca_app: true, srca_readonly: false });
    const [{ secdef }] = await q(`select prosecdef as secdef from pg_proc where oid = $1::regprocedure`, [fn]);
    assert.equal(secdef, false, 'security invoker: it runs with the caller’s rights');
  });

  test("the views' helper functions are executable", async () => {
    for (const fn of ['srca_today()', 'srca_show_example_data()', 'checkin_due_dates(date, integer, text, integer, date)']) {
      for (const role of ['srca_app', 'srca_readonly']) {
        const [{ ok }] = await q('select has_function_privilege($1, $2, $3) as ok', [role, `public.${fn}`, 'EXECUTE']);
        assert.ok(ok, `${role} ${fn}`);
      }
    }
  });
});

// The reporting role reads every table and view except a short, documented list:
// photo bytes, sessions and recovery codes entirely, and the credential columns of
// users, invites and applications. A view owned by srca_owner would read past those
// grants, so no view may touch a withheld table.
describe('srca_readonly (§5.4 reporting)', () => {
  const tablePriv = (t, p) => q('select has_table_privilege($1, $2, $3) as ok', ['srca_readonly', `public.${ident(t)}`, p]).then((r) => r[0].ok);
  const columns = async (t) =>
    q(
      `select column_name as name, has_column_privilege('srca_readonly', $1, column_name, 'SELECT') as ok
         from information_schema.columns where table_schema = 'public' and table_name = $2 order by ordinal_position`,
      [`public.${ident(t)}`, t],
    );

  test('SELECT on every table and view except the withheld ones, and the withheld list is exactly as documented', async () => {
    const withheld = [];
    for (const t of [...tables, ...views]) if (!(await tablePriv(t, 'SELECT'))) withheld.push(t);
    assert.deepEqual(withheld.sort(), [...READONLY_NO_TABLE, ...Object.keys(READONLY_HIDDEN_COLUMNS)].sort());
  });

  test('media_blobs, session and mfa_recovery_codes cannot be read at all', async () => {
    for (const t of READONLY_NO_TABLE) {
      const cols = await columns(t);
      assert.deepEqual(cols.filter((c) => c.ok), [], `${t}: no column grants either`);
      const res = await asRole('srca_readonly', `select count(*) from ${ident(t)}`);
      assert.equal(res.code, INSUFFICIENT_PRIVILEGE, `${t}: ${res.message ?? 'allowed'}`);
    }
  });

  test('users, invites and applications: every column but the credentials', async () => {
    for (const [t, hidden] of Object.entries(READONLY_HIDDEN_COLUMNS)) {
      const cols = await columns(t);
      assert.deepEqual(cols.filter((c) => !c.ok).map((c) => c.name).sort(), [...hidden].sort(), t);
      const visible = cols.filter((c) => c.ok).map((c) => ident(c.name));
      const ok = await asRole('srca_readonly', `select ${visible.join(', ')} from ${ident(t)} limit 1`);
      assert.ok(ok.ok, `${t} visible columns: ${ok.message}`);
      for (const c of hidden) {
        const res = await asRole('srca_readonly', `select ${ident(c)} from ${ident(t)} limit 1`);
        assert.equal(res.code, INSUFFICIENT_PRIVILEGE, `${t}.${c}: ${res.message ?? 'allowed'}`);
      }
      const star = await asRole('srca_readonly', `select * from ${ident(t)} limit 1`);
      assert.equal(star.code, INSUFFICIENT_PRIVILEGE, `select * from ${t} is refused`);
    }
  });

  test('every other table and view can actually be read', async () => {
    const skip = new Set([...READONLY_NO_TABLE, ...Object.keys(READONLY_HIDDEN_COLUMNS)]);
    const refused = [];
    for (const t of [...tables, ...views].filter((x) => !skip.has(x))) {
      const res = await asRole('srca_readonly', `select * from ${ident(t)} limit 1`);
      if (!res.ok) refused.push(`${t}: ${res.message}`);
    }
    assert.deepEqual(refused, []);
  });

  test('no column that looks like a credential is readable, wherever it is', async () => {
    const rows = await q(
      `select table_name as t, column_name as c,
              has_column_privilege('srca_readonly', format('public.%I', table_name), column_name, 'SELECT') as ok
         from information_schema.columns where table_schema = 'public'`,
    );
    const exposed = rows.filter((r) => CREDENTIAL_COLUMN.test(r.c) && r.ok).map((r) => `${r.t}.${r.c}`);
    assert.deepEqual(exposed, []);
  });

  test('no view reads a withheld table (a view runs with its owner’s rights, so it would leak it)', async () => {
    const withheld = [...READONLY_NO_TABLE, ...Object.keys(READONLY_HIDDEN_COLUMNS)];
    const rows = await q(
      `select distinct view_name, table_name from information_schema.view_table_usage
        where view_schema = 'public' and table_name = any($1)`,
      [withheld],
    );
    assert.deepEqual(rows, []);
  });

  test('it can change nothing', async () => {
    const writable = [];
    for (const t of [...tables, ...views]) {
      for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) if (await tablePriv(t, p)) writable.push(`${p} ${t}`);
    }
    assert.deepEqual(writable, []);
    const res = await asRole('srca_readonly', `insert into holidays (date, country_code, name) values ('2099-01-01', 'US', 'probe')`);
    assert.equal(res.code, INSUFFICIENT_PRIVILEGE, res.message);
    for (const s of sequences) {
      const [{ ok }] = await q(`select has_sequence_privilege('srca_readonly', $1, 'USAGE') as ok`, [`public.${ident(s)}`]);
      assert.equal(ok, false, `no USAGE on ${s}`);
    }
  });
});

// A table a future migration adds must get the same baseline grants without anyone
// remembering to write them (ALTER DEFAULT PRIVILEGES in db/roles.sql).
describe('default privileges (tables srca_owner creates later)', () => {
  test('a new table gets the srca_app and srca_readonly baseline; a new sequence gets srca_app USAGE', async () => {
    await su.query('begin');
    try {
      await su.query('set local role srca_owner');
      await su.query('create table zz_p9_default_probe (id bigint generated always as identity primary key, v text)');
      // One privilege per call: a comma-separated list asks whether ANY of them is held.
      const [r] = (
        await su.query(
          `select has_table_privilege('srca_app', 'zz_p9_default_probe', 'SELECT')
                    and has_table_privilege('srca_app', 'zz_p9_default_probe', 'INSERT')
                    and has_table_privilege('srca_app', 'zz_p9_default_probe', 'UPDATE')
                    and has_table_privilege('srca_app', 'zz_p9_default_probe', 'DELETE') as app,
                  has_table_privilege('srca_app', 'zz_p9_default_probe', 'TRUNCATE') as app_truncate,
                  has_table_privilege('srca_readonly', 'zz_p9_default_probe', 'SELECT') as ro,
                  has_table_privilege('srca_readonly', 'zz_p9_default_probe', 'INSERT') as ro_insert,
                  has_sequence_privilege('srca_app', pg_get_serial_sequence('zz_p9_default_probe', 'id'), 'USAGE') as seq`,
        )
      ).rows;
      assert.deepEqual(r, { app: true, app_truncate: false, ro: true, ro_insert: false, seq: true });
    } finally {
      await su.query('rollback');
    }
  });
});
