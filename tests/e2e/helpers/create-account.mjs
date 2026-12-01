#!/usr/bin/env node
// One more staff account for a spec that needs a person global setup does not make
// (helpers/accounts.js runs this):
//   DB_NAME=srca_e2e_… node tests/e2e/helpers/create-account.mjs <key> <roles,comma,separated> <display name>
//   → JSON on the last line
//
// Same reasons as create-users.mjs: a child process, because src/config.js reads the
// database name once, at first import; and the account is made by the API tests'
// createUser, so the password hash and the encrypted MFA secret come from the app's
// own services/users.js. The address is new on every call, so a retried test never
// collides with the account its first attempt made.

import { randomBytes } from 'node:crypto';
import { createUser } from '../../helpers/auth.js';

const [key, rolesArg, displayName] = process.argv.slice(2);
if (!/^[a-z][a-z0-9]{0,20}$/.test(key ?? '') || !rolesArg || !displayName) {
  throw new Error('usage: create-account.mjs <key> <roles> <display name>');
}
const roles = rolesArg.split(',').filter(Boolean);
const tag = randomBytes(3).toString('hex');

const { closeDb } = await import('../../../src/db.js');
try {
  const u = await createUser({
    roles,
    email: `e2e-${key}-${tag}@example.org`,
    displayName,
    // Fixed shape and public, like create-users.mjs: it only exists in a throwaway database.
    password: `e2e ${key} passphrase ${tag} for a throwaway database`,
    mfa: true,
  });
  process.stdout.write(`${JSON.stringify({ id: u.id, email: u.email, password: u.password, displayName: u.displayName, roles: u.roles, mfaSecret: u.mfaSecret })}\n`);
} finally {
  await closeDb();
}
