// Staff sign-in, invites and MFA (§4, §6.3, §10.10, §15). Mounted at / by app.js.
//
//   GET  /login, POST /login        email + password
//   GET  /mfa,   POST /mfa          6-digit code: set up at first sign-in, then checked
//                                  at every sign-in and again before sensitive actions
//                                  (requireRecentMfa sends people to /mfa?next=…)
//   GET  /mfa/recovery, POST …      sign in with a single-use recovery code instead
//   GET  /invite, POST /invite      "Have an invite?": paste the link or code
//   GET  /invite/:token, POST …     accept an invite: name + password, then MFA
//   POST /logout                    sign out (everywhere=1: every device)
//   GET  /api/auth/session          who is signed in + CSRF token, for admin and field scripts
//
// Sign-in is two steps. A correct password starts a *pending* sign-in: the session id
// is regenerated (so a session id planted before sign-in is useless) and the session
// holds only { pending: { userId, … } }, which grants nothing; loadUser ignores it.
// Passing MFA completes it: the id is regenerated again and userId is set. Accounts
// that need no MFA (field-only, with require_mfa_for_field off) complete at once.
//
// Session keys this file writes (all in the `session` table via express-session):
//   pending   { userId, email, next, via: 'login'|'invite', at }  password done, code not yet
//   mfaEnrol  { userId, secretEnc }  the code app being set up (ciphertext only)
//   userId, signedInAt, mfaAt          a completed sign-in (read by middleware/auth.js)
//   flash                              one-time notice on the next page
//
// Every secret check (password, code, recovery code, invite password) sits behind the
// signIn rate limiter (middleware/rateLimits.js), and the account and address locks live
// in services/users.js. Every answer to a wrong credential is the same generic message,
// so the page never says whether an email has an account. Words come from the CMS
// (src/content/pages/auth.js); the views are src/views/public/auth/*.ejs in the bare
// layout. Tables: through services/users.js and services/audit.js only.

import { Router } from 'express';
import { z } from 'zod';
import * as users from '../services/users.js';
import { audit } from '../services/audit.js';
import { applySessionLifetime, clearSessionCookies } from '../middleware/auth.js';
import { signIn as signInLimit } from '../middleware/rateLimits.js';
import { can } from '../middleware/roles.js';
import { adminHomeFor, areaForPath, canOpen } from '../admin/nav.js';

const router = Router();

// A half-finished sign-in is forgotten after 15 minutes: someone who walks away from
// the code prompt starts again with their password.
const PENDING_MS = 15 * 60 * 1000;
const VIEWS = 'public/auth';

// Every screen here can show a QR secret, recovery codes or a token; none may be cached
// by the browser or anything in between (renderPage keeps a Cache-Control already set).
router.use(['/login', '/logout', '/mfa', '/invite', '/api/auth'], (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// ---------------------------------------------------------------------------------
// Where to go after signing in

/**
 * A same-site path from ?next=, or null. Absolute URLs, protocol-relative "//host"
 * and backslash tricks are refused (open-redirect protection), and so are the sign-in
 * pages themselves, which would loop.
 *
 * The check runs on what is returned, not only on what came in: the URL parser removes
 * dot segments, so "/..//evil.example", "/.//evil.example", "/%2e%2e//evil.example"
 * and "/admin/..//evil.example" all pass a check on the input and come out as
 * "//evil.example", which a browser follows to another host.
 */
export function safeNext(raw) {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url;
  try {
    url = new URL(raw, 'http://srca.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'http://srca.invalid') return null;
  const out = url.pathname + url.search;
  if (!out.startsWith('/') || out.startsWith('//') || out.includes('\\') || /%5c/i.test(url.pathname)) return null;
  if (/^\/(login|logout|mfa|invite)(\/|$)/i.test(url.pathname)) return null;
  return out;
}

/**
 * §6.3: field-only users go to /field/, everyone else to their admin home (the
 * Dashboard, or for a Website editor the Website: final polish R23), unless a safe
 * next= says otherwise. An account without the field app that asked for it (an editor
 * who opened /field/ signed out) still goes home, and with `req` the home page says why
 * (final sweep R-1), rather than the person landing in the admin without a word. A next=
 * in an admin area the person cannot open goes home too, not to a 403.
 */
function destinationFor(user, next, req) {
  const fieldOnly = users.isFieldOnly(user);
  const home = fieldOnly ? '/field/' : (adminHomeFor(user) ?? '/admin');
  const path = safeNext(next);
  if (!path) return home;
  const area = path === '/admin' || path.startsWith('/admin/') || path.startsWith('/admin?') ? areaForPath(path) : null;
  if (area && !canOpen(user, area)) return home;
  if (path === '/field' || path.startsWith('/field/')) {
    if (can(user, 'field.use')) return path;
    const cms = req?.res?.locals?.cms;
    if (cms && req.session) req.session.flash = { type: 'info', key: 'auth.login.no_field_notice', message: cms.value('auth.login.no_field_notice') };
    return home;
  }
  // A field-only account can open nothing else that needs signing in.
  return fieldOnly ? home : path;
}

// ---------------------------------------------------------------------------------
// Session steps

/**
 * Swap the session for a new, empty one under a new id (the old row is deleted). Run at
 * each step of sign-in so an id that existed before (planted by someone else, or seen
 * on a shared computer) never becomes a signed-in session.
 */
function regenerate(req) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

// express-session stores a changed session from inside res.end, after it has already
// sent the response's headers, and a browser follows a 303 as soon as the headers
// arrive. Under load the next request (GET /mfa after a password or an invite) then
// read the session as it was before, and the person landed back on /login. So every
// sign-in step stores the session before it redirects.
function save(req) {
  return new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
}

/** Delete the session row (sign-out). Never rejects: a store error must not keep someone signed in on screen. */
function destroy(req) {
  return new Promise((resolve) => {
    if (!req.session) return resolve();
    req.session.destroy(() => resolve());
  });
}

/** Password (or invite) accepted, MFA still to come. */
async function beginPending(req, user, { next, via }) {
  await regenerate(req);
  req.session.pending = { userId: user.id, email: user.email, next: safeNext(next), via, at: Date.now() };
  await save(req);
}

/**
 * Finish signing in. The cookie lifetime depends on who signed in (§15 idle limits);
 * loadUser re-applies it on every request in case their roles change later.
 * @returns {Promise<string>} where to send them
 */
async function completeSignIn(req, user, method, { mfa, next }) {
  await regenerate(req);
  req.session.userId = user.id;
  // The start of the absolute lifetime loadUser enforces (sessions renew on every
  // request, so without it a session used daily would never end).
  req.session.signedInAt = Date.now();
  if (mfa) req.session.mfaAt = Date.now();
  applySessionLifetime(req, user);
  await users.recordLogin(user.id, req, method);
  const destination = destinationFor(user, next, req);
  await save(req);
  return destination;
}

/**
 * The pending sign-in in this session, or null. One older than PENDING_MS is dropped
 * here (with any half-done code-app set-up), so the person starts again at /login.
 */
function pendingOf(req) {
  const p = req.session?.pending;
  if (!p) return null;
  if (!(Date.now() - p.at <= PENDING_MS)) {
    delete req.session.pending;
    delete req.session.mfaEnrol;
    return null;
  }
  return p;
}

/**
 * Who the MFA screens are for and why: 'signin' (pending sign-in), 'recheck' (a
 * signed-in person sent here by requireRecentMfa) or 'reauth' (see below). Null →
 * nobody; go to /login.
 */
async function mfaContext(req) {
  if (req.user) {
    // Signed in without a code app: only a password-only field account (with
    // require_mfa_for_field off) can be. Setting one up from here would let whoever
    // holds the session (a borrowed or lost phone) do it without the password and lock
    // the owner out (middleware/auth.js loadUser). Nothing links here for them: a GET
    // sends them home still signed in (reauthHome), a POST ends the session, so a code
    // app can only follow a fresh password step.
    if (!req.user.mfaEnabled) return { mode: 'reauth', user: req.user };
    const next = safeNext(req.body?.next ?? req.query.next);
    return { mode: 'recheck', user: req.user, stage: 'verify', next };
  }
  const p = pendingOf(req);
  if (!p) return null;
  const user = await users.getUser(p.userId);
  if (!user || user.status !== 'active') {
    delete req.session.pending;
    return null;
  }
  return { mode: 'signin', user, stage: user.mfaEnabled ? 'verify' : 'enrol', next: p.next, via: p.via };
}

// A path with ?next= when there is one (encoded, so it can never break out of the query).
const withNext = (path, next) => (next ? `${path}?next=${encodeURIComponent(next)}` : path);

/**
 * End this session and send the person to sign in again with their password. A
 * re-check lock on the session is left to run out by itself: requests already in
 * flight for the same session must still find it locked.
 */
async function endSessionToLogin(req, res) {
  await destroy(req);
  clearSessionCookies(res);
  return res.redirect(303, '/login');
}

/**
 * GET /mfa or /mfa/recovery for a password-only field session ('reauth'). A GET must not
 * end a session: any site could link or redirect a signed-in phone here and sign it
 * out. They go back to their home page still signed in; only a POST (with its CSRF
 * check) ends the session.
 */
function reauthHome(req, res) {
  return res.redirect(303, destinationFor(req.user, null));
}

// ---------------------------------------------------------------------------------
// Rendering (every visible word comes from src/content/pages/auth.js)

/**
 * Render one sign-in screen in the bare layout (no site header or footer). `error` is a
 * CMS key, never text, so every message an attacker could provoke is editable wording.
 */
function render(res, view, titleKey, locals, status = 200) {
  res.status(status);
  return res.renderPage(`${VIEWS}/${view}`, { title: res.locals.cms.value(titleKey), error: null, ...locals }, { layout: 'bare' });
}

const renderLogin = (res, locals, status) =>
  render(res, 'login', 'auth.login.title', { next: '', email: '', signedOut: false, ...locals }, status);

function renderVerify(res, ctx, { error = null, status = 200 } = {}) {
  return render(res, 'mfa-verify', 'auth.mfa.title', { mode: ctx.mode, next: ctx.mode === 'recheck' ? ctx.next : null, error }, status);
}

async function renderEnrol(req, res, ctx, { error = null, status = 200 } = {}) {
  // One secret per attempt: a wrong code re-shows the same QR so nobody has to rescan.
  if (req.session.mfaEnrol?.userId !== ctx.user.id) {
    req.session.mfaEnrol = { userId: ctx.user.id, secretEnc: users.newMfaSecret(ctx.user) };
  }
  const { secretGrouped, qrDataUrl } = await users.enrolmentDetails(ctx.user, req.session.mfaEnrol.secretEnc);
  return render(res, 'mfa-enrol', 'auth.mfa_enrol.title', { mode: ctx.mode, next: ctx.mode === 'recheck' ? ctx.next : null, secretGrouped, qrDataUrl, error }, status);
}

function renderRecovery(res, ctx, { error = null, status = 200 } = {}) {
  return render(res, 'mfa-recovery', 'auth.mfa_recovery.title', { mode: ctx.mode, next: ctx.mode === 'recheck' ? ctx.next : null, error }, status);
}

const renderInviteStart = (res, locals = {}, status = 200) => render(res, 'invite-start', 'auth.invite_start.title', { value: '', ...locals }, status);
const renderInviteInvalid = (res) => render(res, 'invite-invalid', 'auth.invite_invalid.title', {}, 410);

// ---------------------------------------------------------------------------------
// Sign in

// Lengths are generous caps, not rules: a 1,024-character password is refused by
// bcrypt's 72-byte limit at sign-up anyway, and a failed parse is treated as empty.
const loginSchema = z.object({
  email: z.string().max(320).default(''),
  password: z.string().max(1024).default(''),
  next: z.string().max(1000).optional(),
});

/**
 * GET /login: the sign-in form. Someone already signed in is sent on to where they
 * would land after signing in (their home, or a safe ?next=).
 */
router.get('/login', async (req, res) => {
  if (req.user) {
    const destination = destinationFor(req.user, req.query.next, req);
    if (req.session?.flash) await save(req);
    return res.redirect(303, destination);
  }
  return renderLogin(res, { next: safeNext(req.query.next) ?? '', signedOut: req.query.signed_out === '1' });
});

/**
 * POST /login: check the email and password (users.authenticate applies every lock and
 * audits the outcome). Missing fields → 400; any wrong credential, unknown email,
 * disabled account or lock → 401 with the same generic message. A right password starts
 * a pending sign-in and goes to /mfa, or (no MFA needed) signs in at once.
 */
router.post('/login', signInLimit, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body ?? {});
  const { email, password, next } = parsed.success ? parsed.data : { email: '', password: '' };
  const keep = { next: safeNext(next) ?? '', email: email.trim().slice(0, 254) };
  if (!email.trim() || !password) return renderLogin(res, { ...keep, error: 'auth.login.missing' }, 400);

  const result = await users.authenticate(email, password, req);
  if (!result.ok) return renderLogin(res, { ...keep, error: 'auth.login.error' }, 401);

  const { user } = result;
  if (await users.mfaRequired(user)) {
    await beginPending(req, user, { next, via: 'login' });
    return res.redirect(303, '/mfa');
  }
  return res.redirect(303, await completeSignIn(req, user, 'password', { mfa: false, next }));
});

// ---------------------------------------------------------------------------------
// MFA

const codeSchema = z.object({ code: z.string().max(40).default(''), next: z.string().max(1000).optional() });

/**
 * GET /mfa: the code screen for whoever mfaContext finds. A pending sign-in without a
 * code app gets the set-up screen (QR code and key); everyone else the 6-digit prompt.
 */
router.get('/mfa', async (req, res) => {
  const ctx = await mfaContext(req);
  if (!ctx) return res.redirect(303, '/login');
  if (ctx.mode === 'reauth') return reauthHome(req, res);
  return ctx.stage === 'enrol' ? renderEnrol(req, res, ctx) : renderVerify(res, ctx);
});

/**
 * POST /mfa: three cases, in this order.
 *   1. Set-up (pending sign-in, no code app yet): a right code turns MFA on, finishes
 *      the sign-in and shows the ten recovery codes once, in this response (a second
 *      copy of the same request that lost the race goes back to /mfa).
 *   2. Re-check (signed in, sent here by requireRecentMfa): counted per session; five
 *      wrong codes end the session. A right one stamps mfaAt and goes back to ?next=.
 *   3. Sign-in (pending, code app enrolled): counted against the account-wide code lock
 *      (startAttempt/failAttempt); a right code completes the sign-in.
 * Wrong codes answer 401 so the per-IP sign-in limiter counts them.
 */
router.post('/mfa', signInLimit, async (req, res) => {
  const ctx = await mfaContext(req);
  if (!ctx) return res.redirect(303, '/login');
  if (ctx.mode === 'reauth') return endSessionToLogin(req, res);
  const { code } = codeSchema.safeParse(req.body ?? {}).data ?? { code: '' };

  if (ctx.stage === 'enrol') {
    const enrol = req.session.mfaEnrol;
    if (enrol?.userId !== ctx.user.id) return renderEnrol(req, res, ctx, { error: 'auth.mfa_enrol.error', status: 400 });
    const { secret } = await users.enrolmentDetails(ctx.user, enrol.secretEnc);
    // Wrong codes while setting up don't count toward the lockout: people are still
    // learning the app, and the rate limiter already caps guessing.
    const step = users.totpStep(secret, code);
    if (step === null) return renderEnrol(req, res, ctx, { error: 'auth.mfa_enrol.error', status: 401 });

    const codes = await users.enableMfa(ctx.user.id, enrol.secretEnc, req, { step });
    // MFA was already on: a second copy of this request (a double-click) finished the
    // set-up first and its page has the codes. Nothing is replaced; /mfa now asks for a
    // code as at any sign-in (or sends a session the twin ended to /login).
    if (!codes) return res.redirect(303, '/mfa');
    delete req.session.mfaEnrol;
    // Set-up happens only in a pending sign-in, after the password (mfaContext).
    const destination = await completeSignIn(req, ctx.user, ctx.via === 'invite' ? 'invite+code' : 'password+code', { mfa: true, next: ctx.next });
    // Shown in this response, never stored: the codes exist in plain text only here.
    return render(res, 'recovery-codes', 'auth.recovery_codes.title', { codes, destination });
  }

  // A signed-in person confirming their code again: counted per session, never against
  // the account, so no one else's failures can block it (services/users.js).
  if (ctx.mode === 'recheck') {
    const attempt = users.startRecheck(req);
    if (!attempt.allowed) return endSessionToLogin(req, res);
    if (!(await users.verifyUserTotp(ctx.user.id, code))) {
      const { endSession } = await users.failRecheck(ctx.user.id, req, 'wrong sign-in code (re-check)', attempt);
      if (endSession) return endSessionToLogin(req, res);
      return renderVerify(res, ctx, { error: 'auth.mfa.error', status: 401 });
    }
    users.clearRecheck(req);
    await users.clearFailures(ctx.user.id);
    req.session.mfaAt = Date.now();
    const destination = destinationFor(ctx.user, ctx.next, req);
    await save(req);
    return res.redirect(303, destination);
  }

  // The try is counted before the code is checked (services/users.js startAttempt), so
  // parallel guesses cannot all slip in under the five-failure lock.
  const attempt = await users.startAttempt(ctx.user.id);
  if (!attempt.allowed) {
    await users.refusedAttempt(ctx.user.id, req);
    return renderVerify(res, ctx, { error: 'auth.login.error', status: 401 });
  }
  if (!(await users.verifyUserTotp(ctx.user.id, code))) {
    await users.failAttempt(ctx.user.id, req, 'wrong sign-in code', attempt);
    return renderVerify(res, ctx, { error: 'auth.mfa.error', status: 401 });
  }
  return res.redirect(303, await completeSignIn(req, ctx.user, ctx.via === 'invite' ? 'invite+code' : 'password+code', { mfa: true, next: ctx.next }));
});

/**
 * GET /mfa/recovery: "Lost your phone? Use a recovery code". Someone still setting up a
 * code app has no recovery codes yet, so they are sent back to /mfa.
 */
router.get('/mfa/recovery', async (req, res) => {
  const ctx = await mfaContext(req);
  if (!ctx) return res.redirect(303, '/login');
  if (ctx.mode === 'reauth') return reauthHome(req, res);
  if (ctx.stage === 'enrol') return res.redirect(303, withNext('/mfa', ctx.mode === 'recheck' ? ctx.next : null));
  return renderRecovery(res, ctx);
});

/**
 * POST /mfa/recovery: spend one recovery code instead of a 6-digit code. Same counting
 * as /mfa (account lock at sign-in, per-session count on a re-check). Success says how
 * many codes are left in a flash message, so the person knows to make new ones.
 */
router.post('/mfa/recovery', signInLimit, async (req, res) => {
  const ctx = await mfaContext(req);
  if (!ctx) return res.redirect(303, '/login');
  if (ctx.mode === 'reauth') return endSessionToLogin(req, res);
  if (ctx.stage === 'enrol') return res.redirect(303, '/mfa');
  const { code } = codeSchema.safeParse(req.body ?? {}).data ?? { code: '' };

  // Sign-in: the account-wide code lock. Re-check: this session's own count (see /mfa).
  const recheck = ctx.mode === 'recheck';
  const attempt = recheck ? users.startRecheck(req) : await users.startAttempt(ctx.user.id);
  if (!attempt.allowed) {
    if (recheck) return endSessionToLogin(req, res);
    await users.refusedAttempt(ctx.user.id, req);
    return renderRecovery(res, ctx, { error: 'auth.login.error', status: 401 });
  }
  const result = await users.useRecoveryCode(ctx.user.id, code, req);
  if (!result.ok) {
    if (recheck) {
      const { endSession } = await users.failRecheck(ctx.user.id, req, 'wrong recovery code (re-check)', attempt);
      if (endSession) return endSessionToLogin(req, res);
    } else {
      await users.failAttempt(ctx.user.id, req, 'wrong recovery code', attempt);
    }
    return renderRecovery(res, ctx, { error: 'auth.mfa_recovery.error', status: 401 });
  }
  let destination;
  if (ctx.mode === 'signin') {
    destination = await completeSignIn(req, ctx.user, 'password+recovery_code', { mfa: true, next: ctx.next });
  } else {
    users.clearRecheck(req);
    await users.clearFailures(ctx.user.id);
    req.session.mfaAt = Date.now();
    destination = destinationFor(ctx.user, ctx.next);
  }
  const notice = String(res.locals.cms.value('auth.mfa_recovery.used_notice')).replace('{count}', String(result.remaining));
  req.session.flash = { type: 'info', message: notice };
  await save(req);
  return res.redirect(303, destination);
});

// ---------------------------------------------------------------------------------
// Invites

// GET /invite: "Have an invite?" for someone who has the code but not a clickable link
// (the sign-in page links here: CMS link auth.login.invite_link; §10.10).
router.get('/invite', (req, res) => renderInviteStart(res));

// POST /invite: pull the token out of whatever was pasted and go to its page. Nothing
// is looked up here, so it needs no sign-in limit; the token page itself is limited.
router.post('/invite', (req, res) => {
  const { link } = z.object({ link: z.string().max(2000).default('') }).parse(req.body ?? {});
  const token = users.extractInviteToken(link);
  if (!token) return renderInviteStart(res, { value: link.slice(0, 300), error: 'auth.invite_start.error' }, 400);
  return res.redirect(303, `/invite/${token}`);
});

const acceptSchema = z.object({
  displayName: z.string().max(200).default(''),
  password: z.string().max(1024).default(''),
  passwordConfirm: z.string().max(1024).default(''),
});

function renderInvite(res, invite, token, locals = {}, status = 200) {
  return render(res, 'invite', 'auth.invite.title', { email: invite.email, token, displayName: '', ...locals }, status);
}

// GET /invite/:token: the sign-up form (name, password twice) for an open link; any
// other state (unknown, used, expired, account disabled) gets one 410 page that does
// not say which.
router.get('/invite/:token', async (req, res) => {
  const found = await users.findInvite(req.params.token);
  if (found.state !== 'open') return renderInviteInvalid(res);
  return renderInvite(res, found.invite, req.params.token);
});

/**
 * POST /invite/:token: accept the invite. The form is checked here first (name, the
 * two passwords match, §15 password rules) so the person sees which field to fix (400);
 * users.acceptInvite then re-checks the link under row locks and activates the account
 * (audited user.invite_accept). Staff then set up their code app straight away.
 */
router.post('/invite/:token', signInLimit, async (req, res) => {
  const { token } = req.params;
  const found = await users.findInvite(token);
  if (found.state !== 'open') return renderInviteInvalid(res);
  const { displayName, password, passwordConfirm } = acceptSchema.parse(req.body ?? {});
  const name = displayName.trim();

  let error = null;
  if (!name || name.length > 120) error = 'auth.invite.error_name';
  else if (password !== passwordConfirm) error = 'auth.invite.error_mismatch';
  else {
    const problem = users.passwordProblem(password, { email: found.invite.email });
    if (problem) error = `auth.invite.error_${problem}`;
  }
  if (error) return renderInvite(res, found.invite, token, { displayName: name.slice(0, 120), error }, 400);

  let user;
  try {
    user = await users.acceptInvite(token, { displayName: name, password }, req);
  } catch (err) {
    // Lost a race with another tab, or expired between the two reads.
    if (err?.code === 'invite_invalid') return renderInviteInvalid(res);
    throw err;
  }
  // Holding the emailed link and choosing a password is the first factor; MFA follows
  // straight away so the account is never usable without it (§9.11).
  if (await users.mfaRequired(user)) {
    await beginPending(req, user, { next: null, via: 'invite' });
    return res.redirect(303, '/mfa');
  }
  return res.redirect(303, await completeSignIn(req, user, 'invite', { mfa: false, next: null }));
});

// ---------------------------------------------------------------------------------
// Sign out

const logoutSchema = z.object({ everywhere: z.enum(['1', 'true']).optional() });

/**
 * POST /logout (a POST with the CSRF token, so another site cannot sign people out).
 * Audits auth.logout, or with everywhere=1 deletes every session of the account
 * (users.signOutEverywhere, audited user.sign_out_everywhere). Then this session is
 * destroyed and its cookie cleared. Signed-out callers just get the same answer.
 */
router.post('/logout', async (req, res) => {
  const { everywhere } = logoutSchema.safeParse(req.body ?? {}).data ?? {};
  if (req.user) {
    if (everywhere) await users.signOutEverywhere(req.user.id, req);
    else await audit(req, { action: 'auth.logout', entityType: 'user', entityId: req.user.id });
  }
  users.clearRecheck(req);
  await destroy(req);
  clearSessionCookies(res);
  // The field app signs out with fetch and handles the answer itself (§10.10).
  if (req.get('X-SRCA-Client') === 'field' || req.accepts(['html', 'json']) === 'json') return res.status(204).end();
  return res.redirect(303, '/login?signed_out=1');
});

// ---------------------------------------------------------------------------------
// Session info for scripts

/**
 * { user, csrfToken } for the admin's fetch calls (X-CSRF-Token) and the field app's
 * "am I signed in?" check. No token for signed-out callers, so polling this never
 * creates a session row.
 */
router.get('/api/auth/session', (req, res) => {
  const u = req.user;
  res.json({
    user: u ? { id: u.id, email: u.email, displayName: u.displayName, roles: u.roles } : null,
    csrfToken: u ? String(res.locals.csrfToken) : null,
  });
});

export default router;
