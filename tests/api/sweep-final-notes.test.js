// The final fix round on the build session's notes (sweep, 2026-12-03).
//
//   1. scripts/lib/dbsetup.mjs: a `npm test` run lost a file to "tuple concurrently
//      updated" at `ALTER ROLE srca_app ... PASSWORD`. The cluster lock orders resets
//      made through dbsetup, but anything else (db-init on the same server, psql) can
//      change the same role at the same moment. Two resets run at once here while a
//      third session holds an uncommitted ALTER ROLE on the role, the way such a writer
//      would: both resets must finish, whether the password was already right (nothing
//      is written) or had to change (the write is retried).
//   3. RB-7 (rollback rehearsal): GET /admin/inquiries/reports made the example draft,
//      and the facts behind a draft were read with five queries at once on one
//      transaction's connection ("Calling client.query() when the client is already
//      executing a query", an error from pg 9). A page view now writes nothing, and no
//      query is sent to a pg client that is still busy with another.
//   2 and 7: the hand-over records MIG-1 and the migrations server.js needs, and
//      docs/infrastructure.md's launch step replaces the preview record (a 308 for
//      /unsubscribe/*) instead of deleting it.
//
// Set-up: createTestApp with the demo seed (this file's own database); one demo project
// is made real so a report's facts have a project to read. The dbsetup tests use a throwaway
// login role (srca_test_role_<pid>), never srca_app, so no other test file's sign-in is
// touched, and throwaway databases srca_test_<pid>_race_a/_b (the pid keeps the test
// helper's sweep away from them while this file runs); all are dropped afterwards.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';
import { ROOT_DIR, dropDatabase, resetDatabase, storedPasswordMatches } from '../../scripts/lib/dbsetup.mjs';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const qr = await import('../../src/services/quarterly-reports.js');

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

// ---------------------------------------------------------------------------------
// 3. RB-7: the Quarterly reports list

/**
 * Count every pg query sent to a client that is still running (or queueing) another:
 * what pg 8 warns about once per process and pg 9 refuses.
 */
function watchBusyClients() {
  const original = pg.Client.prototype.query;
  const busy = [];
  pg.Client.prototype.query = function query(config, ...rest) {
    if (this._activeQuery || this._queryQueue?.length) busy.push(String(typeof config === 'string' ? config : config?.text).slice(0, 80));
    return original.call(this, config, ...rest);
  };
  return { busy, stop: () => (pg.Client.prototype.query = original) };
}

describe('RB-7: the Quarterly reports list', () => {
  let admin;
  let csrf;
  const post = (path, form) => request.post(path).set('Cookie', admin.cookie).type('form').send({ _csrf: csrf, ...form });
  const count = async (table, where = {}) => Number((await db(table).where(where).count({ n: '*' }))[0].n);

  before(async () => {
    admin = await signedInCookie(['admin']);
    // One real project, so the facts behind a draft take every read (figures, goal,
    // updates, stories), not only the organisation's figures.
    await db('projects').where({ slug: 'solar-classroom-and-teacher-training' }).update({ is_example: false });
  });

  test('opening the empty list makes no report, no audit row and no activity', async () => {
    assert.equal(await count('quarterly_reports'), 0);
    const audits = await count('audit_log');
    for (let i = 0; i < 2; i += 1) {
      const res = await request.get('/admin/inquiries/reports').set('Cookie', admin.cookie);
      assert.equal(res.status, 200);
      assert.match(res.text, /No reports yet\./);
      assert.match(res.text, /Make the example report/);
      csrf = csrfFrom(res.text);
    }
    assert.equal(await count('quarterly_reports'), 0, 'a page view makes no draft');
    assert.equal(await count('audit_log'), audits, 'and writes no audit row');
  });

  test('making the example report and a new report send no query to a busy pg client', async () => {
    const watcher = watchBusyClients();
    let example;
    try {
      const res = await post('/admin/inquiries/reports/example', {});
      assert.equal(res.status, 303);
      example = Number(/\/(\d+)$/.exec(res.headers.location)?.[1]);
      assert.ok(example, res.headers.location);
      const options = await qr.quarterOptions();
      const made = await post('/admin/inquiries/reports', { quarter: options[1].key });
      assert.equal(made.status, 303);
    } finally {
      watcher.stop();
    }
    assert.deepEqual(watcher.busy, []);
    assert.equal(await count('quarterly_reports'), 2);
    const body = JSON.stringify((await db('quarterly_reports').where({ id: example }).first('body')).body);
    assert.match(body, /Solar classroom/i, 'the real project has its section');
    assert.equal(await count('audit_log', { action: 'quarterly_report.create', entity_id: String(example) }), 1);
  });

  test('a Send decision reads recipients and progress one after the other', async () => {
    const id = (await db('quarterly_reports').orderBy('id').first('id')).id;
    const watcher = watchBusyClients();
    try {
      // News sending is off, so the decision is refused; the reads come before that.
      await assert.rejects(qr.startSend(id, { req: { user: { id: admin.id }, ip: null, id: null } }), (err) => err.status === 409);
    } finally {
      watcher.stop();
    }
    assert.deepEqual(watcher.busy, []);
  });
});

// ---------------------------------------------------------------------------------
// 2 and 7: the documents say what the code does

const read = (file) => readFileSync(path.join(ROOT_DIR, file), 'utf8');
// Markdown with its line breaks and indents folded, so a phrase can be matched across lines.
const flat = (text) => text.replace(/\s+/g, ' ');
/** The text of a numbered item in a Markdown list, from "N. " up to the next item. */
function item(text, n, next = n + 1) {
  const start = text.search(new RegExp(`^\\s*${n}\\. `, 'm'));
  assert.ok(start >= 0, `item ${n}`);
  const rest = text.slice(start);
  const end = rest.slice(3).search(new RegExp(`^\\s*(${next}\\. |## )`, 'm'));
  return flat(end < 0 ? rest : rest.slice(0, end + 3));
}

describe('the documents match the code', () => {
  const handover = read('docs/REDESIGN_HANDOVER.md');
  const build = handover.slice(handover.indexOf('## 5. For the build session'));

  test('item 2: the hand-over applies every migration server.js needs and records MIG-1', () => {
    const needed = [...new Set(read('server.js').match(/\d{4}-\d\d-\d\d-[a-z0-9-]+\.sql/g))];
    assert.ok(needed.includes('2026-12-04-final-polish.sql'), needed.join(', '));
    const step3 = item(build, 3);
    for (const file of needed) assert.ok(step3.includes(file), `§5 step 3 names ${file}`);
    assert.match(step3, /MIG-1/);
    assert.match(step3, /quiet database/);
    assert.match(step3, /deadlock detected/);
    // The frozen file keeps its comment: the correction lives in the hand-over only.
    assert.match(read('db/migrations/2026-12-04-final-polish.sql'), /views first \(a query locks the\s+-- views it names before their base tables/);
  });

  test('item 7: at launch the preview record is replaced with a 308 for /unsubscribe/*, not deleted', () => {
    const infra = flat(read('docs/infrastructure.md'));
    assert.doesNotMatch(infra, /then delete the preview record/);
    assert.match(infra, /`https:\/\/preview-rl9vjv\.solomonriseandcare\.org\/unsubscribe\/\*` with a \*\*308\*\* to the same path on `https:\/\/solomonriseandcare\.org`/);
  });
});
