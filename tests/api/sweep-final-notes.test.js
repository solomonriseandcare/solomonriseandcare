// The final fix round on the build session's notes (sweep, 2026-12-03).
//
//   1. scripts/lib/dbsetup.mjs: a `npm test` run lost a file to "tuple concurrently
//      updated" at `ALTER ROLE srca_app ... PASSWORD`. The cluster lock orders resets
//      made through dbsetup, but anything else (db-init on the same server, psql) can
//      change the same role at the same moment. Two resets run at once here while a
//      third session holds an uncommitted ALTER ROLE on the role, the way such a writer
//      would: both resets must finish, whether the password was already right (nothing
//      is written) or had to change (the write is retried).
//
// Set-up: createTestApp (this file's own database). The dbsetup tests use a throwaway
// login role (srca_test_role_<pid>), never srca_app, so no other test file's sign-in is
// touched, and throwaway databases srca_test_<pid>_race_a/_b (the pid keeps the test
// helper's sweep away from them while this file runs); all are dropped afterwards.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { dropDatabase, resetDatabase, storedPasswordMatches } from '../../scripts/lib/dbsetup.mjs';

await createTestApp();

// ---------------------------------------------------------------------------------
// 1. Two database resets at once, with another writer on the same role

const adminUrl = process.env.DB_ADMIN_URL;
const ROLE = `srca_test_role_${process.pid}`;
const DBS = ['a', 'b'].map((x) => `srca_test_${process.pid}_race_${x}`);

async function superuser(name) {
  const client = new pg.Client({ connectionString: adminUrl, application_name: name });
  await client.connect();
  return client;
}

/**
 * Run two resets (roles.sql only) of the throwaway databases at once for ROLE with
 * `password`, while another session has changed ROLE to `otherPassword` and not yet
 * committed: the db-init or psql writer the cluster lock cannot see. That session
 * commits as soon as a reset is seen waiting on it, or once both resets are done.
 * @returns {Promise<{results: PromiseSettledResult<void>[], waited: boolean}>}
 */
async function twoResetsBesideAnOpenAlter(password, otherPassword) {
  const other = await superuser('srca-sweep-other-writer');
  const watch = await superuser('srca-sweep-watch');
  try {
    await other.query('begin');
    await other.query(`alter role ${other.escapeIdentifier(ROLE)} with login password ${other.escapeLiteral(otherPassword)}`);
    let settled = false;
    const resets = Promise.allSettled(DBS.map((dbName) => resetDatabase({ adminUrl, dbName, appUser: ROLE, appPassword: password, files: [] })));
    resets.then(() => (settled = true));
    let waited = false;
    const until = Date.now() + 60_000;
    while (!settled && !waited && Date.now() < until) {
      const { rows } = await watch.query(
        "select 1 from pg_stat_activity where application_name = 'srca-dbsetup' and wait_event_type = 'Lock' and query like $1",
        [`ALTER ROLE ${watch.escapeIdentifier(ROLE)}%`],
      );
      waited = rows.length > 0;
      if (!waited) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await other.query('commit');
    return { results: await resets, waited };
  } finally {
    await other.query('rollback').catch(() => {});
    await other.end().catch(() => {});
    await watch.end().catch(() => {});
  }
}

describe('dbsetup: two resets at once beside another writer on the role', () => {
  let su;
  const stored = async () => (await su.query('select rolpassword from pg_authid where rolname = $1', [ROLE])).rows[0]?.rolpassword;
  const setPassword = (password) => su.query(`alter role ${su.escapeIdentifier(ROLE)} with login password ${su.escapeLiteral(password)}`);

  before(async () => {
    su = await superuser('srca-sweep-final-notes');
    await su.query(`drop role if exists ${su.escapeIdentifier(ROLE)}`);
    await su.query(`create role ${su.escapeIdentifier(ROLE)} nologin`);
  });

  after(async () => {
    for (const dbName of DBS) await dropDatabase({ adminUrl, dbName }).catch(() => {});
    await su.query(`drop role if exists ${su.escapeIdentifier(ROLE)}`).catch(() => {});
    await su.end();
  });

  test('storedPasswordMatches reads the verifier Postgres itself stored', async () => {
    await setPassword('correct horse');
    const scram = await stored();
    assert.match(scram, /^SCRAM-SHA-256\$/);
    assert.equal(storedPasswordMatches(scram, ROLE, 'correct horse'), true);
    assert.equal(storedPasswordMatches(scram, ROLE, 'correct horsf'), false);
    const md5 = `md5${(await su.query('select md5($1) as h', [`correct horse${ROLE}`])).rows[0].h}`;
    assert.equal(storedPasswordMatches(md5, ROLE, 'correct horse'), true);
    assert.equal(storedPasswordMatches(md5, 'someone_else', 'correct horse'), false);
    assert.equal(storedPasswordMatches(null, ROLE, 'correct horse'), false);
  });

  test('the password is already right: both resets finish and neither writes', async () => {
    await setPassword('same-password');
    const { results, waited } = await twoResetsBesideAnOpenAlter('same-password', 'same-password');
    assert.deepEqual(
      results.map((r) => r.reason?.message ?? r.status),
      ['fulfilled', 'fulfilled'],
    );
    assert.equal(waited, false, 'no reset waited on the other session: there was nothing to write');
    assert.equal(storedPasswordMatches(await stored(), ROLE, 'same-password'), true);
  });

  test('the password must change: the reset that meets the other writer retries, and both finish', async () => {
    await setPassword('old-password');
    const { results, waited } = await twoResetsBesideAnOpenAlter('new-password', 'other-password');
    assert.equal(waited, true, 'a reset had to write and waited on the other session');
    assert.deepEqual(
      results.map((r) => r.reason?.message ?? r.status),
      ['fulfilled', 'fulfilled'],
    );
    const now = await stored();
    assert.equal(storedPasswordMatches(now, ROLE, 'new-password'), true, 'the reset’s password won');
    assert.equal(storedPasswordMatches(now, ROLE, 'other-password'), false);
    const { rows } = await su.query('select rolcanlogin from pg_authid where rolname = $1', [ROLE]);
    assert.equal(rows[0].rolcanlogin, true);
  });
});
