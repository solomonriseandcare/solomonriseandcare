// Staff accounts beyond the ones global setup makes (admin, editor, field, field2), for
// specs about two different people doing the same job: a second reviewer who declares
// a conflict of interest while the first one scores (§4 note 2, §9.10).
//
//   import { addAccount } from './helpers/accounts.js';
//   addAccount('reviewer2', { roles: ['editor'], displayName: 'Test Second Reviewer' });
//   const second = await staffSession(browser, 'reviewer2', { baseURL });
//
// The account is created in the run's database by create-account.mjs and registered
// under `key` in this worker's E2E_USERS, so the ordinary signIn(page, key) and
// staffSession(browser, key) sign it in through the real /login → /mfa pages.
// Accounts are setup, like global setup's: specs still never change the data they test
// behind the app's back (helpers/db.js).

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ROOT_DIR } from '../../../scripts/lib/dbsetup.mjs';
import { readTarget } from './target.js';

/**
 * Create a staff account (enrolled in MFA) and make it known to signIn under `key`.
 * @param {string} key lower-case name to sign in with, e.g. 'reviewer2'
 * @param {{roles: string[], displayName: string}} opts
 * @returns {{id: number, email: string, password: string, displayName: string, roles: string[], mfaSecret: string}}
 */
export function addAccount(key, { roles, displayName }) {
  const users = JSON.parse(process.env.E2E_USERS ?? 'null');
  if (!users) throw new Error('E2E_USERS is not set: run the specs with `npm run test:e2e` so global setup creates the accounts.');
  // create-account.mjs prints the new account as JSON on its last line of output.
  const out = execFileSync(process.execPath, [path.join('tests', 'e2e', 'helpers', 'create-account.mjs'), key, roles.join(','), displayName], {
    cwd: ROOT_DIR,
    // NODE_ENV=test: silent logger (stdout carries only the JSON) and cheap bcrypt, as
    // in global setup. MFA_ENC_KEY comes with the inherited environment: the server
    // must decrypt the secret this process encrypts.
    env: { ...process.env, NODE_ENV: 'test', DB_NAME: readTarget().dbName, DB_POOL_MAX: '2' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const account = JSON.parse(out.trim().split('\n').pop());
  users[key] = account;
  // signIn reads E2E_USERS on every call; this worker's copy is the one it sees.
  process.env.E2E_USERS = JSON.stringify(users);
  return account;
}
