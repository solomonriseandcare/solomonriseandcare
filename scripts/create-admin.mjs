#!/usr/bin/env node
// Create the first admin, or send an existing one a fresh invite, from the command
// line (§17: run once after the first deploy; also the way back in if the only admin
// loses both their phone and their recovery codes).
//
//   npm run create-admin -- --email owner@example.org
//   npm run create-admin                      # uses ADMIN_EMAIL from the environment
//
// It prints a one-time invite link (valid 7 days). Opening it lets the person choose
// their name and password and set up MFA, exactly like an invite from the Team screen,
// so this script never handles a password. Re-inviting an existing account replaces
// its password and MFA when the link is used, and the audit log records the invite as
// coming from the command line.
//
// The link is written to this terminal only (stdout), never to the application log:
// it is a credential until it is used.

import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log('Usage: npm run create-admin -- --email owner@example.org   (or set ADMIN_EMAIL)');
  process.exit(0);
}

// Imported after argument parsing so --help works without a database.
const { default: config } = await import('../src/config.js');
const { createInvite, getUserByEmail } = await import('../src/services/users.js');
const { closeDb } = await import('../src/db.js');

const email = (values.email ?? config.adminEmail ?? '').trim();
if (!email) {
  console.error('No email given. Use --email someone@example.org or set ADMIN_EMAIL.');
  process.exit(1);
}

try {
  const existing = await getUserByEmail(email);
  if (existing?.status === 'disabled') {
    // A link would let a disabled account choose a new password and walk back in, so
    // the service refuses; enabling it is an admin's deliberate step on the Team screen.
    // There is always an active admin to do that (the last one cannot be disabled).
    console.error(`${email} belongs to a disabled account. An admin can enable it on the Team screen; then run this again.`);
    process.exitCode = 1;
  } else {
    await issueInvite(existing);
  }
} catch (err) {
  // Plain message only: error objects can carry query parameters.
  console.error(`create-admin failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}

async function issueInvite(existing) {
  const invite = await createInvite(
    { email, roles: ['admin'], invitedBy: null, allowExisting: true, actorLabel: 'command line (create-admin)' },
    null,
  );
  const what = existing && existing.status !== 'invited' ? 'A new invite for the existing account' : 'An admin invite';
  console.log(`\n${what} ${email} is ready.`);
  if (existing && existing.status !== 'invited') {
    console.log('Using it will replace that account\'s password and sign-in code, and sign it out everywhere.');
  }
  console.log(`\nOpen this link to finish setting up (works once, until ${invite.expiresAt.toISOString()}):\n\n  ${invite.url}\n`);
  if (!config.publicBaseUrl.startsWith('https://')) {
    console.log(`(The link uses PUBLIC_BASE_URL, currently ${config.publicBaseUrl}.)\n`);
  }
}
