// House rule 6 of the final polish: scripts/db-reset.mjs, scripts/db-init.mjs and
// scripts/db-migrate.mjs refuse to change srca_redesign_dev (a database holding real
// content) unless --i-mean-it is given. Every run here points at a closed port (127.0.0.1:9), so even a broken guard
// could not reach a database: the test proves the refusal comes first, by its message.

// Why: srca_redesign_dev is a local database holding the owner's real content, and a
// mistaken `npm run db:reset` against it would wipe that work. The scripts refuse it
// by name unless --i-mean-it is given.
//
// Set-up: no test database and no app. Each script runs as a child process with only the
// variables below; DB_ADMIN_URL, DB_HOST and DB_PORT point at port 9, where nothing
// listens. Variables passed this way win over the worktree's .env (the scripts use
// process.loadEnvFile, which never overwrites a set variable), so even a script whose
// guard was broken would fail to connect instead of touching a real database.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { ROOT_DIR, envValue } from '../../scripts/lib/dbsetup.mjs';

const NOWHERE = 'postgres://nobody:nothing@127.0.0.1:9/postgres';
const run = (script, args, env) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT_DIR,
    // Variables given here win over .env (process.loadEnvFile never overwrites them).
    env: { PATH: process.env.PATH, NODE_ENV: 'development', DB_ADMIN_URL: NOWHERE, DB_HOST: '127.0.0.1', DB_PORT: '9', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });

// Every writing mode of the three scripts is refused by name, while read-only --check
// still runs. --i-mean-it gets past the guard, which here shows as a connection failure.
describe('srca_redesign_dev is protected (house rule 6)', () => {
  test('db:reset and seed:demo refuse it', () => {
    for (const args of [[], ['--seed-demo']]) {
      const res = run('scripts/db-reset.mjs', args, { DB_NAME: 'srca_redesign_dev' });
      assert.equal(res.status, 1, res.stderr || res.stdout);
      assert.match(res.stderr, /Refusing to (reset|load demo data into) "srca_redesign_dev": it holds real content/);
      assert.match(res.stderr, /--i-mean-it/);
      assert.doesNotMatch(res.stdout, /Resetting database|Loading demo data/);
    }
  });

  test('db:reset with --i-mean-it gets past the guard (and then fails only to connect here)', () => {
    const res = run('scripts/db-reset.mjs', ['--i-mean-it'], { DB_NAME: 'srca_redesign_dev' });
    assert.notEqual(res.status, 0);
    assert.doesNotMatch(res.stderr, /holds real content/);
    assert.match(res.stdout, /Resetting database "srca_redesign_dev"/);
  });

  test('another database name is not refused by the guard', () => {
    const res = run('scripts/db-reset.mjs', [], { DB_NAME: 'srca_fp_guard_check' });
    assert.doesNotMatch(res.stderr, /holds real content/);
  });

  test('db:migrate refuses it (and --check still reads)', () => {
    const res = run('scripts/db-migrate.mjs', [], { DB_NAME: 'srca_redesign_dev' });
    assert.equal(res.status, 1, res.stderr || res.stdout);
    assert.match(res.stderr, /Refusing to migrate "srca_redesign_dev": it holds real content/);
    assert.match(res.stderr, /--i-mean-it/);
    const check = run('scripts/db-migrate.mjs', ['--check'], { DB_NAME: 'srca_redesign_dev' });
    assert.doesNotMatch(check.stderr, /holds real content/);
    const meant = run('scripts/db-migrate.mjs', ['--i-mean-it'], { DB_NAME: 'srca_redesign_dev' });
    assert.doesNotMatch(meant.stderr, /holds real content/);
  });

  test('db-init refuses every writing mode on it, and --check still reads', () => {
    for (const args of [[], ['--seed-demo'], ['--seed-demo-only'], ['--sync-app-password'], ['--migrate', 'db/migrations/2026-12-04-final-polish.sql']]) {
      const res = run('scripts/db-init.mjs', ['--no-tls', '--host', 'localhost', '--port', '9', '--database', 'srca_redesign_dev', ...args], {});
      assert.equal(res.status, 1, `${args.join(' ')}: ${res.stderr || res.stdout}`);
      assert.match(res.stderr, /Refusing to change "srca_redesign_dev": it holds real content/, args.join(' '));
    }
    const check = run('scripts/db-init.mjs', ['--no-tls', '--host', 'localhost', '--port', '9', '--database', 'srca_redesign_dev', '--check'], {
      SRCA_MASTER_USER: 'nobody',
      SRCA_MASTER_PASSWORD: 'nothing',
    });
    assert.doesNotMatch(check.stderr, /holds real content/);
  });
});

// db-reset.mjs and db-migrate.mjs read the environment as src/config.js does: an empty
// DB_NAME= or DB_USERNAME= (what `cp .env.example .env` leaves) is unset, so the default
// applies, rather than an empty database name or role.
// A blank DB_NAME= (as `cp .env.example .env` leaves it) must mean the default
// database, never an empty name, matching how the app itself reads its environment.
describe('an empty .env value is unset in the database scripts (as in src/config.js)', () => {
  test('envValue: empty and blank are unset; a value is trimmed', () => {
    const name = `SRCA_ENV_VALUE_TEST_${process.pid}`;
    try {
      for (const v of ['', '   ']) {
        process.env[name] = v;
        assert.equal(envValue(name, 'fallback'), 'fallback', JSON.stringify(v));
        assert.equal(envValue(name), undefined);
      }
      process.env[name] = ' srca_x ';
      assert.equal(envValue(name, 'fallback'), 'srca_x');
      delete process.env[name];
      assert.equal(envValue(name, 'fallback'), 'fallback');
    } finally {
      delete process.env[name];
    }
  });

  test('db:reset with DB_NAME= and DB_USERNAME= empty resets the default database', () => {
    const res = run('scripts/db-reset.mjs', [], { DB_NAME: '', DB_USERNAME: '' });
    assert.notEqual(res.status, 0, 'and then fails only to connect here');
    assert.match(res.stdout, /Resetting database "srca"/);
  });

  test('db:migrate with DB_NAME= empty reads the default database', () => {
    const res = run('scripts/db-migrate.mjs', ['--check'], { DB_NAME: '' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /database "srca" on 127\.0\.0\.1:9/);
  });
});
