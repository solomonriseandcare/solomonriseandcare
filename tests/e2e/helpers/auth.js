// Signing in as the run's test accounts, through the real pages: /login, then the
// 6-digit code on /mfa (MFA is required for every role, §4), so every spec that acts as
// someone also exercises CSRF, the session cookie and MFA the way a phone or a laptop
// does.
//
//   import { signIn, testUser } from './helpers/auth.js';
//   await signIn(page, 'field');                 // lands on /field/
//   await signIn(page, 'admin');                 // lands on /admin (the Dashboard)
//   await signIn(page, 'editor', { next: '/admin/website' });
//
// Accounts are made by global setup (create-users.mjs) and arrive in E2E_USERS.

import { expect } from '@playwright/test';
import { generateSync } from 'otplib';
import { query } from './db.js';

// The length of one TOTP time step in seconds (RFC 6238's default, as the server uses).
const STEP_S = 30;
// A sign-in that works moves on within a second or two; anything slower is a refusal
// (wrong account, lockout, rate limit) or the wrong server answering, and should fail
// in seconds with the page's own message rather than at the test's timeout.
const STEP_TIMEOUT_MS = 15_000;

/**
 * One of the run's accounts: { id, email, password, displayName, roles, mfaSecret }
 * (the field account also has projectIds, the example projects it is assigned to;
 * field2 starts on no project, see create-users.mjs).
 * @param {'admin'|'editor'|'field'|'field2'} role
 */
export function testUser(role) {
  const users = JSON.parse(process.env.E2E_USERS ?? 'null');
  if (!users) throw new Error('E2E_USERS is not set: run the specs with `npm run test:e2e` so global setup creates the accounts.');
  if (!users[role]) throw new Error(`No end-to-end account for "${role}" (have: ${Object.keys(users).join(', ')}).`);
  return users[role];
}

/**
 * A code the server will accept now. The server spends each 30 s step once per account
 * (RFC 6238 §5.2, users.mfa_last_step) and accepts one step either side, so the step
 * is chosen from what the database says was used last, not from memory: a retried test
 * or a second worker signing the same account in would otherwise replay a spent code
 * and count a failure toward the five-try lockout.
 * @param {{id: number, mfaSecret: string}} user
 */
export async function freshCode(user) {
  for (;;) {
    const [row] = await query('select mfa_last_step from users where id = $1', [user.id]);
    const last = row?.mfa_last_step == null ? -1 : Number(row.mfa_last_step);
    const now = Math.floor(Date.now() / 1000 / STEP_S);
    const step = Math.max(now, last + 1);
    if (step <= now + 1) return generateSync({ secret: user.mfaSecret, epoch: step * STEP_S });
    // Both the current and the next code are spent: wait for the clock.
    await new Promise((resolve) => setTimeout(resolve, ((now + 1) * STEP_S) * 1000 - Date.now() + 100));
  }
}

/**
 * Wait for the sign-in step to move on, or fail with what the page says instead (the
 * sign-in screens show their refusal in #form-error).
 * @param {import('@playwright/test').Page} page
 * @param {(url: URL) => boolean} arrived
 * @param {string} step
 */
async function moveOn(page, arrived, step) {
  try {
    await page.waitForURL(arrived, { timeout: STEP_TIMEOUT_MS });
  } catch (err) {
    const said = await page
      .locator('#form-error')
      .innerText({ timeout: 1000 })
      .catch(() => null);
    throw new Error(`Sign-in stopped at ${step}: still on ${page.url()}${said ? ` saying "${said.trim()}"` : ' with no error message'}. (${err.message.split('\n')[0]})`);
  }
}

/**
 * Sign in through /login and /mfa and wait until the app has taken the browser to its
 * destination (/field/ for the field account, /admin for staff, or `next`).
 * @param {import('@playwright/test').Page} page
 * @param {'admin'|'editor'|'field'|'field2'} role
 * @param {{next?: string}} [opts]
 * @returns {Promise<ReturnType<typeof testUser>>}
 */
export async function signIn(page, role, { next } = {}) {
  const user = testUser(role);
  await page.goto(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  await page.locator('#login-email').fill(user.email);
  await page.locator('#login-password').fill(user.password);
  await page.locator('form[action="/login"] button[type="submit"]').click();
  await moveOn(page, (url) => url.pathname === '/mfa', `the password (${user.email})`);

  await page.locator('#mfa-code').fill(await freshCode(user));
  await page.locator('form[action="/mfa"] button[type="submit"]').click();
  await moveOn(page, (url) => !['/login', '/mfa'].includes(url.pathname), 'the 6-digit code');
  if (next) await expect(page).toHaveURL((url) => url.pathname === new URL(next, url).pathname);
  return user;
}
