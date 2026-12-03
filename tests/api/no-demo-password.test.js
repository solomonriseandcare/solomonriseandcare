// No password or password hash for a demo account in a committed file (final polish
// R27, call 27). db/seed-demo.sql runs on production too, so a password written there,
// or in the README that tells people how to use it, would be a known credential on every
// database it touches. The demo accounts are invited with no password on purpose; the
// demo field account's strong password is set by hand (Julian's checklist item 9a).
//
// How it sets up: nothing to set up. The file needs no database or app: it reads the
// committed files as text and searches them with the two patterns below. The last test
// runs the patterns on known good and bad lines, so a pattern that stopped matching
// would fail here rather than let a password through silently.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

// bcrypt ($2a$/$2b$/$2y$ + cost + 53 characters), and the scrypt/argon2 forms for good measure.
const HASH = /\$2[aby]?\$\d{2}\$[./A-Za-z0-9]{53}|\$argon2(id|i|d)\$|\$scrypt\$/;
// PASSWORD_VALUE: "password" or "passphrase", then ":", "=", "is" or a table bar, then
// a value of at least 6 characters that is not a "none" style phrase.
const PASSWORD_VALUE = /pass(word|phrase)\s*(:|=|is|\|)\s*[`"']?(?!\s*$)(?!(none|no password|not set|nothing|n\/a)\b)[^\s`"'|]{6,}/i;

test('db/seed-demo.sql gives no account a password or a password hash', () => {
  const sql = read('db/seed-demo.sql');
  assert.doesNotMatch(sql, HASH, 'a password hash in the demo seed');
  assert.doesNotMatch(sql, /\bcrypt\s*\(|gen_salt\s*\(/i, 'a password made in SQL');
  // Every insert into users names its columns, and password_hash is never one of them.
  const inserts = [...sql.matchAll(/insert\s+into\s+users\s*\(([^)]*)\)/gi)].map((m) => m[1]);
  assert.ok(inserts.length >= 1, 'the seed still makes its demo accounts');
  for (const cols of inserts) assert.doesNotMatch(cols, /password/i, `insert into users (${cols.trim()})`);
  assert.doesNotMatch(sql, /update\s+users\s+set[^;]*password/i, 'a password set by an update');
});

test('README.md names no password for a demo account', () => {
  const md = read('README.md');
  assert.doesNotMatch(md, HASH, 'a password hash in the README');
  const demoLines = md.split('\n').filter((line) => /demo|example\.org/i.test(line));
  assert.ok(demoLines.length > 0, 'the README still describes the demo accounts');
  for (const line of demoLines) assert.doesNotMatch(line, PASSWORD_VALUE, line.trim().slice(0, 160));
});

test('the check itself catches a password and a hash', () => {
  assert.match('$2b$12$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234', HASH);
  assert.match('Sign in as field.demo@example.org, password: Tulagi-2026-boat', PASSWORD_VALUE);
  assert.doesNotMatch('an example field account and editor who are invited only (no password; an admin sends the invite again)', PASSWORD_VALUE);
});
