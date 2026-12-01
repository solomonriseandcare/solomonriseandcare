#!/usr/bin/env node
// The end-to-end run's accounts, created by global setup in a child process:
//   DB_NAME=srca_e2e_… node tests/e2e/helpers/create-users.mjs   → JSON on the last line
//
// A child process because the app's modules read their configuration once, at first
// import (src/config.js); loading them inside the Playwright runner would pin the runner
// to one database for good. The accounts are made by tests/helpers/auth.js createUser,
// the API tests' helper, so the password hash and the encrypted MFA secret come from
// the app's own services/users.js and stay in step with it. Specs still sign in through
// the real /login → /mfa pages (helpers/auth.js).
//
// The passwords are fixed and public: they only ever exist in a throwaway srca_e2e_*
// database. The TOTP secrets are new each run and reach the specs in E2E_USERS.

import { createUser } from '../../helpers/auth.js';

// Display names start with a neutral word, so the field app greets "Welcome, Test!"
// rather than a made-up person (§2.1 applies to test data shown on screen too).
const ACCOUNTS = {
  admin: { roles: ['admin'], email: 'e2e-admin@example.org', displayName: 'Test Admin', password: 'e2e admin passphrase for a throwaway database' },
  editor: { roles: ['editor'], email: 'e2e-editor@example.org', displayName: 'Test Editor', password: 'e2e editor passphrase for a throwaway database' },
  field: { roles: ['field'], email: 'e2e-field@example.org', displayName: 'Test Field Worker', password: 'e2e field passphrase for a throwaway database' },
  // On no project at all. The core-loop specs build their own project and put this
  // account on its field team through the admin, as an owner would; using `field` there
  // would add projects to its phone and break the offline spec, which counts on that
  // account holding exactly the example projects and their due check-ins.
  field2: { roles: ['field'], email: 'e2e-field2@example.org', displayName: 'Test Field Worker Two', password: 'e2e second field passphrase for a throwaway database' },
};

const { default: db, closeDb } = await import('../../../src/db.js');
try {
  const users = {};
  for (const [key, account] of Object.entries(ACCOUNTS)) {
    const u = await createUser({ ...account, mfa: true });
    users[key] = { id: u.id, email: u.email, password: u.password, displayName: u.displayName, roles: u.roles, mfaSecret: u.mfaSecret };
  }
  // The field app only shows assigned projects (§4). The demo field account is assigned
  // to every example project; the test account gets the same team places.
  const projectIds = await db('projects').where({ is_example: true }).pluck('id');
  if (projectIds.length) {
    await db('project_assignments')
      .insert(projectIds.map((projectId) => ({ project_id: projectId, user_id: users.field.id })))
      .onConflict(['project_id', 'user_id'])
      .ignore();
  }
  users.field.projectIds = projectIds;
  process.stdout.write(`${JSON.stringify(users)}\n`);
} finally {
  await closeDb();
}
