// Staff accounts (§4, §9.11, §15): passwords, lockout, MFA (TOTP + recovery codes),
// invites, roles, disabling and "sign out everywhere". Routes and the Team screen call
// these functions; account changes (credentials, roles, status, invites) go only through
// here, so every rule below holds no matter which screen made the change. Two narrow
// exceptions write these tables directly: the field app's Contact us fills in a missing
// users.phone (services/field-help-intake.js), and Data → Tables can end or shorten an
// invite's expires_at (services/data.js).
//
// Who calls it:
//   routes/auth.js          sign-in, MFA, recovery codes, invites, sign-out
//   middleware/auth.js      getSessionUser, isFieldOnly, mfaRequired, touchLastSeen (every request)
//   routes/admin/team.js    invite, roles, disable/enable, reset MFA, Unlock now, sign out devices
//   routes/admin/settings.js  Your account: details, password, code app, recovery codes
//   services/data.js        Data → Tables → Staff accounts (roles and status, same rules)
//   services/team.js        mfaRequired and normalizeEmail (the Team list's "Sign-in" column)
//   services/crm.js, crm-contacts.js, portal.js  normalizeEmail only (same address rules)
//   middleware/rateLimits.js  normalizeEmail, for the per-email limiter keys
//   jobs/auth.js            the hourly expireInvites record
//   scripts/create-admin.mjs  the very first admin's invite (createInvite, allowExisting)
//
// Tables: users (password_hash, mfa_*, failed_logins, locked_until, status, last_*),
// user_roles + roles, invites + invite_roles, mfa_recovery_codes, session (deleted rows
// end sign-ins), audit_log (every auth event; also read back to count wrong passwords
// and earlier lockouts), email_log (read to cap security alerts), settings (read).
//
// The three locks, in one place (details at each section below):
//   1. per account AND address, in memory: 5 wrong passwords lock that address only
//      (signInThrottle.js), doubling each time. A stranger cannot lock the owner out.
//   2. per account, in the database: 5 wrong sign-in or recovery codes lock the
//      account (users.failed_logins / locked_until), escalating 15 min → 1 h → 24 h.
//      Only someone who already has the password can reach this step.
//   3. account-wide ceiling: 30 wrong passwords in 24 hours (counted from audit_log)
//      refuse every address the account has never signed in from, and alert admins.
//
// Secrets kept by this module and how:
//   password       bcrypt hash (cost 12), computed on a worker thread (passwordHash.js)
//   TOTP secret    AES-256-GCM ciphertext under MFA_ENC_KEY, bound to the user id
//   recovery code  SHA-256 hash; each code carries ~78 bits of randomness, so a fast
//                  hash is enough (bcrypt would cost ~0.3 s per stored code per try)
//   invite token   SHA-256 hash of 256 random bits; only the emailed link has the token

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as passwordPool from './passwordHash.js';
import * as throttle from './signInThrottle.js';
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCode from 'qrcode';
import { z } from 'zod';
import config, { ROOT_DIR } from '../config.js';
import db from '../db.js';
import { ipKeyGenerator } from 'express-rate-limit';
import logger from '../logger.js';
import { audit, hashIp } from './audit.js';
import { sendEmail } from './email.js';
import { EMAIL_CAPS, emailCapReached } from './emailCaps.js';
import { getSetting } from './settings.js';
import { ROLES } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';

// ---------------------------------------------------------------------------------
// Policy constants (§15)

/**
 * bcrypt work factor. §15 fixes 12 (~250 ms per hash on a t4g instance). Tests use 4
 * (the library's minimum): the suites create and sign in dozens of accounts, and at 12
 * every one costs a quarter of a second of CPU, which multiplies across the four
 * parallel test files. The cost is stored inside each hash, so nothing hashed under
 * test settings could ever be mistaken for a production hash.
 */
export const BCRYPT_COST = config.isTest ? 4 : 12;
export const PASSWORD_MIN_LENGTH = 12;
// bcrypt ignores everything after 72 bytes. Refusing longer passwords is more honest
// than silently accepting characters that make no difference.
export const PASSWORD_MAX_BYTES = 72;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
export const INVITE_DAYS = 7; // §9.11
export const RECOVERY_CODE_COUNT = 10;
/** The Authenticator-app label shown next to the code on the phone. */
export const TOTP_ISSUER = 'SRCA';
// ±1 step of 30 s (§15). otplib v13 takes the tolerance in seconds.
const TOTP_TOLERANCE_SECONDS = 30;

export const ROLE_KEYS = Object.freeze(Object.values(ROLES));

// 254 is the longest address SMTP can deliver to (RFC 5321 path limit less the brackets).
const emailSchema = z.email().max(254);

/** Lower-cased, trimmed email (citext compares case-insensitively; this keeps logs and keys consistent too). */
export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

// ---------------------------------------------------------------------------------
// Passwords

// The common-passwords list (src/data/common-passwords.txt: SecLists top-1000 plus long
// breach-common ones, DECISIONS §5), read once at start-up. Lines starting with # are notes.
const COMMON = new Set(
  readFileSync(path.join(ROOT_DIR, 'src', 'data', 'common-passwords.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith('#')),
);

/**
 * Is this password on (or trivially built from) the common-passwords list?
 * Beyond an exact match it catches the usual ways people stretch a short password to
 * twelve characters: a listed word with digits or symbols around it ("Summer2024!!",
 * "1234password"), and padding with one or two repeated characters ("aaaaaaaaaaaa").
 * @param {string} password
 * @param {string[]} [personal] words that must not be the whole password either (the
 *   person's email name), for the same reason
 */
export function isCommonPassword(password, personal = []) {
  const lower = String(password).toLowerCase();
  if (COMMON.has(lower)) return true;
  if (new Set(lower).size < 4) return true;
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (core.length >= 3 && (COMMON.has(core) || personal.includes(core))) return true;
  return personal.includes(lower);
}

/**
 * Check a new password against §15. Returns null when acceptable, otherwise a reason
 * the page turns into an editable message.
 * @param {string} password
 * @param {{email?: string}} [context]
 * @returns {null|'too_short'|'too_long'|'too_common'}
 */
export function passwordProblem(password, { email } = {}) {
  const pw = String(password ?? '');
  // Length in characters (code points), so an accented or non-Latin passphrase is
  // measured the way the person counts it.
  if ([...pw].length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (Buffer.byteLength(pw, 'utf8') > PASSWORD_MAX_BYTES) return 'too_long';
  const local = normalizeEmail(email).split('@')[0];
  if (isCommonPassword(pw, local && local.length >= 3 ? [local] : [])) return 'too_common';
  return null;
}

// Every hash and compare runs on a worker thread (services/passwordHash.js), so a burst
// of sign-in attempts cannot stall the pages everyone else is loading. When the pool is
// full the check is refused at once with 503 rather than queued without end.
/** The pool's 'busy' refusal as the 503 a person sees; any other error passes through. */
function busy(err) {
  if (err?.code !== 'busy') return err;
  const out = new HttpError(503, 'busy', 'Signing in is busy right now. Please try again in a moment.');
  out.headers = { 'Retry-After': '5' };
  return out;
}

/** Run one pool call, turning a full pool into the 503 above. */
async function runHash(fn) {
  try {
    return await fn();
  } catch (err) {
    throw busy(err);
  }
}

/**
 * bcrypt hash of a new password at BCRYPT_COST (worker thread; 503 when busy). Callers
 * check passwordProblem first: this hashes whatever it is given.
 * @returns {Promise<string>} a 60-character $2a$/$2b$ hash for users.password_hash
 */
export function hashPassword(password) {
  return runHash(() => passwordPool.hash(String(password), BCRYPT_COST));
}

/** Does this password match the stored bcrypt hash? (Worker thread; 503 when busy.) */
export function checkPassword(password, hash) {
  return runHash(() => passwordPool.compare(String(password ?? ''), hash));
}

// A real hash to compare against when the email is unknown or the account cannot sign
// in, so those answers take as long as a wrong password and response time does not
// reveal which emails have accounts (§15 "generic error messages").
let dummyHash;
async function burnPasswordCheck(password) {
  dummyHash ??= hashPassword('srca-dummy-password-for-timing').catch((err) => {
    dummyHash = undefined; // a busy pool must not leave a rejected promise behind
    throw err;
  });
  await checkPassword(password, await dummyHash);
}

// ---------------------------------------------------------------------------------
// Reading users

/**
 * A users row (with its aggregated role keys) in the shape the app passes around.
 * Deliberately leaves out password_hash, mfa_secret_enc and the other secrets, so a user
 * object can be logged, rendered or audited without leaking them.
 */
function toUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    roles: (row.roles ?? []).filter(Boolean).sort(),
    status: row.status,
    mfaEnabled: row.mfa_enabled,
    lastLoginAt: row.last_login_at ?? null,
    lockedUntil: row.locked_until ?? null,
    createdAt: row.created_at,
  };
}

/**
 * One row per user with every role key gathered into an array. Left joins, so a user
 * with no role yet (an invited person: their roles wait on the invite) still appears,
 * with roles '{}'. `q` may be a transaction so a caller reads its own uncommitted change.
 */
function userQuery(q = db) {
  return q('users as u')
    .leftJoin('user_roles as ur', 'ur.user_id', 'u.id')
    .leftJoin('roles as r', 'r.id', 'ur.role_id')
    .groupBy('u.id')
    .select(
      'u.id', 'u.email', 'u.display_name', 'u.status', 'u.mfa_enabled', 'u.last_login_at', 'u.locked_until', 'u.created_at',
      db.raw('coalesce(array_agg(r.key order by r.key) filter (where r.key is not null), \'{}\') as roles'),
    );
}

/** One user with roles, or null. Never includes hashes or secrets. */
export async function getUser(id, q = db) {
  if (!Number.isSafeInteger(Number(id))) return null;
  return toUser(await userQuery(q).where('u.id', Number(id)).first());
}

/** One user by email (any status), or null. */
export async function getUserByEmail(email, q = db) {
  return toUser(await userQuery(q).where('u.email', normalizeEmail(email)).first());
}

/** The signed-in user for loadUser: active accounts only, in the req.user shape. */
export async function getSessionUser(id) {
  const user = await getUser(id);
  if (!user || user.status !== 'active') return null;
  return { id: user.id, email: user.email, displayName: user.displayName, roles: user.roles, mfaEnabled: user.mfaEnabled };
}

/** True when every role the user holds is `field` (§15: those sessions last 30 days). */
export function isFieldOnly(user) {
  const roles = user?.roles ?? [];
  return roles.length > 0 && roles.every((r) => r === ROLES.FIELD);
}

/**
 * Is this account on MFA_EXEMPT_EMAILS (DECISIONS §166: the judges' demo login), so it
 * signs in, and passes requireRecentMfa, with its password alone? Synchronous, because
 * requireRecentMfa is. Never for an account that has set up a code app: like the field
 * setting, the exemption is for an account that can't use codes, not to weaken one
 * that does.
 */
export function isMfaExempt(user) {
  if (!user || user.mfaEnabled || !user.email) return false;
  return config.mfaExemptEmails.includes(normalizeEmail(user.email));
}

/**
 * Must this user pass MFA to sign in? Always for staff (§4); for field-only accounts
 * the admin may switch it off (require_mfa_for_field), for phones without an
 * authenticator app. Someone who already enrolled keeps being asked: the setting
 * exists for people who can't use codes, not to weaken accounts that can.
 */
export async function mfaRequired(user) {
  if (user.mfaEnabled) return true;
  if (isMfaExempt(user)) return false;
  if (!isFieldOnly(user)) return true;
  return Boolean(await getSetting('require_mfa_for_field'));
}

// ---------------------------------------------------------------------------------
// Signing in

/**
 * Check an email and password, applying the lockout (§15: 5 failures lock for 15
 * minutes, on top of the per-IP rate limit). The lock is per account AND client
 * address (services/signInThrottle.js): five wrong passwords from one address lock
 * the account for that address, doubling with each new lock, while the owner on any
 * other connection still signs in. On top of it, an account-wide ceiling (below) refuses
 * new addresses once an account has had about 30 wrong passwords in a day. Every
 * outcome is audited; the caller shows the same generic message for all failures.
 * @returns {Promise<{ok: true, user: object} | {ok: false}>}
 */
export async function authenticate(email, password, req) {
  const parsed = emailSchema.safeParse(normalizeEmail(email));
  const row = parsed.success ? await db('users').where('email', parsed.data).first('id', 'password_hash', 'status') : null;

  if (!row) {
    await burnPasswordCheck(password);
    // The attempted email is not recorded: it may be a typo of someone's personal address.
    await audit(req, { action: 'auth.login_failure', entityType: 'user', reason: 'unknown account', actorLabel: 'sign-in attempt' });
    return { ok: false };
  }
  if (row.status !== 'active' || !row.password_hash) {
    await burnPasswordCheck(password);
    await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: row.id, reason: `account ${row.status}`, actorLabel: 'sign-in attempt' });
    return { ok: false };
  }
  // The account-wide ceiling (below): past it, only addresses this account has signed
  // in from before may try a password at all.
  const ceiling = await passwordCeiling(row.id, req);
  if (ceiling.refused) {
    await burnPasswordCheck(password);
    await refusedAttempt(row.id, req, CEILING_REFUSED_REASON);
    // A refused try makes sure the admins heard: the alert may have failed, or been held
    // by the email cap, when the ceiling was reached. Idempotent, and once announced it
    // costs two small reads.
    await alertPasswordCeiling(row.id, req);
    return { ok: false };
  }
  const key = throttle.passwordKey(row.id, req);
  const attempt = throttle.claim(key);
  if (!attempt.allowed) {
    // Locked tries still pay the bcrypt cost, so timing does not reveal the lock.
    await burnPasswordCheck(password);
    await refusedAttempt(row.id, req, 'locked for this address');
    return { ok: false };
  }
  let right;
  try {
    right = await checkPassword(password, row.password_hash);
  } catch (err) {
    throttle.refund(key, attempt); // never checked, so not a failure
    throw err;
  }
  if (right !== true) {
    await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: row.id, reason: WRONG_PASSWORD_REASON, actorLabel: 'sign-in attempt' });
    // Decided from a count taken now that this failure is written, never from
    // ceiling.failures: that was read before the password check, and parallel tries all
    // read it before the others wrote. The last of them to write always sees the total.
    await alertPasswordCeiling(row.id, req);
    if (attempt.lastTry && throttle.lockedUntil(key)) {
      const until = throttle.lockedUntil(key);
      await audit(req, {
        action: 'auth.lockout',
        entityType: 'user',
        entityId: row.id,
        after: { lockedMinutes: Math.round((until - Date.now()) / 60000), scope: 'address' },
        reason: `${throttle.MAX_FAILURES} wrong passwords from one address`,
        actorLabel: 'system',
      });
      // Final polish R27: the owner and the admins hear of every lockout. Not awaited:
      // the emails (one to the owner, one per admin) must not hold the answer, or its
      // delay would tell a real account from an unknown email (the !row path sends none).
      void sendSignInAlert(row.id, { kind: 'lockout', reason: 'password', until });
    }
    return { ok: false };
  }
  // The password was right, so this try is not a failure. The account-wide count of
  // wrong codes is left alone: a run of wrong codes before it still counts, or someone
  // holding the password could alternate it with code guesses forever. A completed
  // sign-in clears both.
  throttle.refund(key, attempt);
  return { ok: true, user: await getUser(row.id) };
}

// ---------------------------------------------------------------------------------
// The account-wide ceiling on wrong passwords (verification item 7)
//
// The per-address lock above lets each new address start at zero, and a field-only
// account may sign in with its password alone (DECISIONS §38), so a bot with many
// addresses could keep guessing one account's password. On top of the per-address lock:
//
//   count      wrong passwords for this account in the last 24 hours, from every address,
//              since its last completed sign-in: the audit_log rows authenticate already
//              writes (auth.login_failure, reason 'wrong password'), so the count lives
//              in the database and holds across instances and restarts. No new column.
//   ceiling    at ACCOUNT_PASSWORD_CEILING (30) or more, a password from an address this
//              account has never completed a sign-in from is refused without being
//              checked (audited as a refused try, which does not add to the count).
//              Addresses with an auth.login_success row for this account keep working,
//              under their own per-address lock; IPv6 is matched by its /56 network, as
//              the per-address lock does (after.ipHash on the success row, hidden on
//              Activity).
//   clears     on a completed sign-in (a known address, or accepting a new invite from
//              Team, which is also how a password is reset), or as the failures age
//              past 24 hours.
//   alert      when an account is at the ceiling, one auth.lockout row (scope
//              'account') and one email to every active admin, at most once per account
//              per 24 hours and per run (a sign-in starts a new run). Every wrong
//              password counts again after writing its own failure, and every refused
//              try checks too, so a burst of parallel tries cannot pass 30 unannounced;
//              an advisory lock makes them agree on one alert. When every admin's email
//              was over its hourly cap (emailCaps.js), the row says so (emailsHeld) and
//              the alert is tried again on a try after that hour.
//
// It applies to every account; staff accounts also have their sign-in code, but their
// password is still worth protecting from guessing.

/** Wrong passwords for one account, across all addresses, in CEILING_HOURS (about 30; see above). */
export const ACCOUNT_PASSWORD_CEILING = 30;
export const CEILING_HOURS = 24;
const WRONG_PASSWORD_REASON = 'wrong password';
export const CEILING_REFUSED_REASON = 'too many wrong passwords for this account: refused from an address it has never signed in from';

/** Salted hash of the client's network (IPv4 address, IPv6 /56), as the per-address lock groups them. */
function networkHash(req) {
  return req?.ip ? hashIp(ipKeyGenerator(req.ip)) : null;
}

/**
 * Wrong passwords for this account in the last CEILING_HOURS since its last completed
 * sign-in, and whether a password from this request's address is refused.
 * @returns {Promise<{failures: number, refused: boolean}>}
 */
export async function passwordCeiling(userId, req) {
  const failures = await wrongPasswords(userId);
  if (failures < ACCOUNT_PASSWORD_CEILING) return { failures, refused: false };
  return { failures, refused: !(await knownAddress(userId, req)) };
}

// The account's last completed sign-in or Unlock now (or none): a run of failures, its
// alert and the escalation of the code lock start after it (final polish R27: Unlock now
// clears the account-wide ceiling count too).
const LAST_SIGN_IN = `coalesce((select max(s.at) from audit_log s
                                where s.entity_type = 'user' and s.entity_id = ? and s.action in ('auth.login_success', 'auth.unlock')), '-infinity')`;

/** Wrong passwords for this account in the last CEILING_HOURS, since its last completed sign-in. */
async function wrongPasswords(userId, conn = db) {
  const id = String(userId);
  const { rows } = await conn.raw(
    `select count(*)::int as n
       from audit_log f
      where f.entity_type = 'user' and f.entity_id = ? and f.action = 'auth.login_failure' and f.reason = ?
        and f.at > now() - make_interval(hours => ?)
        and f.at > ${LAST_SIGN_IN}`,
    [id, WRONG_PASSWORD_REASON, CEILING_HOURS, id],
  );
  return rows[0].n;
}

// A held alert (every admin's email over the sign_in_alert cap) is retried after the
// cap's own window.
const HELD_ALERT_HOURS = EMAIL_CAPS.sign_in_alert.perAddress.hours;
// Note on the SQL in this section: audit_log.entity_id is text (it holds ids of every
// kind), so user ids are compared as strings; `after` is jsonb, read with ->>.

/**
 * Has this run of failures been announced: an auth.lockout row (scope 'account') since
 * the account's last completed sign-in, within CEILING_HOURS? A row whose emails were
 * all held back by the cap counts for HELD_ALERT_HOURS only.
 */
async function ceilingAnnounced(userId, conn = db) {
  const id = String(userId);
  const { rows } = await conn.raw(
    `select exists (
       select 1 from audit_log l
        where l.entity_type = 'user' and l.entity_id = ? and l.action = 'auth.lockout' and l.after ->> 'scope' = 'account'
          and l.at > now() - make_interval(hours => ?)
          and l.at > ${LAST_SIGN_IN}
          and (coalesce(l.after ->> 'emailsHeld', 'false') <> 'true' or l.at > now() - make_interval(hours => ?))
     ) as announced`,
    [id, CEILING_HOURS, id, HELD_ALERT_HOURS],
  );
  return rows[0].announced;
}

/** Has this account ever completed a sign-in from this request's address (or IPv6 network)? */
async function knownAddress(userId, req) {
  const exact = req?.ip ? hashIp(req.ip) : null;
  const network = networkHash(req);
  if (!exact && !network) return false;
  // Either the exact address (audit_log.ip_hash, written for every row) or its network
  // (after.ipHash, written by recordLogin with the IPv6 /56 grouping). Both are non-null
  // here: req.ip is set whenever either is, so knex never turns where(col, null) into
  // "ip_hash is null".
  const row = await db('audit_log')
    .where({ entity_type: 'user', entity_id: String(userId) })
    .where('action', 'auth.login_success')
    .where((q) => q.where('ip_hash', exact).orWhereRaw("after ->> 'ipHash' = ?", [network]))
    .first('id');
  return Boolean(row);
}

/**
 * If the account is at the ceiling and this run has not been announced (ceilingAnnounced),
 * audit it and email every active admin. Safe to call on any try: it counts for itself,
 * after the caller's failure is written, and an advisory lock makes parallel callers
 * agree on one alert. Never throws (a sign-in answer must not depend on an email).
 */
export async function alertPasswordCeiling(userId, req) {
  try {
    if ((await wrongPasswords(userId)) < ACCOUNT_PASSWORD_CEILING) return;
    if (await ceilingAnnounced(userId)) return; // the usual answer on a refused try, without the lock
    const recipients = await db.transaction(async (trx) => {
      // A transaction-scoped advisory lock keyed on (this feature, this account): every
      // instance's parallel tries queue here, and it is released at commit.
      await trx.raw('select pg_advisory_xact_lock(hashtext(?), ?)', ['srca-password-ceiling', Number(userId)]);
      // Again under the lock: a parallel try may have announced it, or a sign-in cleared it.
      if (await ceilingAnnounced(userId, trx)) return null;
      if ((await wrongPasswords(userId, trx)) < ACCOUNT_PASSWORD_CEILING) return null;
      const { rows: admins } = await trx.raw(
        `select distinct u.email::text as email
           from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
          where u.status = 'active' and r.key = ?`,
        [ROLES.ADMIN],
      );
      // An admin over the hourly cap would get nothing (sendEmail answers 'capped'). When
      // that is every admin, the row says the emails were held, so a later try sends them.
      const open = [];
      for (const { email } of admins) if (!(await emailCapReached('sign_in_alert', email, trx))) open.push(email);
      const held = admins.length > 0 && open.length === 0;
      await audit(
        req,
        {
          action: 'auth.lockout',
          entityType: 'user',
          entityId: userId,
          after: { scope: 'account', ceiling: ACCOUNT_PASSWORD_CEILING, hours: CEILING_HOURS, adminsEmailed: open.length, ...(held ? { emailsHeld: true } : {}) },
          reason: `${ACCOUNT_PASSWORD_CEILING} wrong passwords for this account within ${CEILING_HOURS} hours: addresses it has never signed in from are refused until it signs in`,
          actorLabel: 'system',
        },
        trx,
      );
      return open;
    });
    if (!recipients?.length) return;
    const user = await getUser(userId);
    // Sent after the transaction commits, so the lockout row exists even if an email
    // fails. sendEmail applies the sign_in_alert cap itself (a capped email answers
    // 'capped' and writes no email_log row) and logs every other outcome.
    for (const email of recipients) {
      await sendEmail({
        to: email,
        templateKey: 'sign_in_alert',
        data: { name: user?.displayName ?? `account ${userId}`, count: ACCOUNT_PASSWORD_CEILING, hours: CEILING_HOURS, link: `${config.publicBaseUrl}/admin/team` },
        related: { type: 'user', id: Number(userId) },
      });
    }
  } catch (err) {
    logger.error({ err: { name: err?.name, message: err?.message }, userId }, 'sign-in: could not send the password ceiling alert');
  }
}

// The account-wide lock below (users.failed_logins / locked_until) counts wrong sign-in
// codes and recovery codes. Reaching the code step takes the right password, so only
// someone who has it can add to this count; wrong passwords are counted per address
// instead (signInThrottle.js), so a stranger cannot lock the owner out.
//
// The lockout counts each try *before* the secret is checked (startAttempt), not after
// it fails. Checking first and counting afterwards let every request already in flight
// read "not locked": ten parallel guesses were all checked against a limit of five.
// Claiming a slot with one conditional UPDATE means at most MAX_FAILED_LOGINS secrets
// are ever compared per lock window, however many requests arrive at once, without
// holding a row lock (and a pool connection) through a 250 ms bcrypt compare.
//
// failed_logins is the run so far, including tries still in flight. The try that takes
// it to MAX sets locked_until at once, so later requests are refused while it is being
// checked; if that try turns out right, refundAttempt lifts the lock again. When a lock
// has run out, the next try starts a new run at 1.

// Escalating code locks (final polish R27): each further lockout of the same account
// within 24 hours locks for longer, 15 minutes, then 1 hour, then 24 hours. A completed
// sign-in or Unlock now starts again at 15 minutes. Counted from the auth.lockout rows
// failAttempt writes (scope 'code'; older rows have no scope), so it holds across
// instances and restarts.
export const CODE_LOCK_STEPS_MINUTES = Object.freeze([LOCK_MINUTES, 60, 24 * 60]);
const ESCALATION_HOURS = 24;

/** Code lockouts of this account in the last 24 hours, since its last sign-in or unlock. */
export async function recentCodeLockouts(userId, conn = db) {
  const id = String(userId);
  const { rows } = await conn.raw(
    `select count(*)::int as n
       from audit_log l
      where l.entity_type = 'user' and l.entity_id = ? and l.action = 'auth.lockout'
        and coalesce(l.after ->> 'scope', 'code') = 'code'
        and l.at > now() - make_interval(hours => ?)
        and l.at > ${LAST_SIGN_IN}`,
    [id, ESCALATION_HOURS, id],
  );
  return rows[0].n;
}

/** How long the next code lock of this account lasts, in minutes. */
export async function codeLockMinutes(userId) {
  const n = await recentCodeLockouts(userId);
  return CODE_LOCK_STEPS_MINUTES[Math.min(n, CODE_LOCK_STEPS_MINUTES.length - 1)];
}

/**
 * Claim one sign-in code or recovery-code try for this account.
 * @returns {Promise<{allowed: boolean, lastTry: boolean}>} allowed false → locked (do
 *   not check the secret); lastTry → this try reached the limit and set the lock
 */
export async function startAttempt(userId) {
  const minutes = await codeLockMinutes(userId);
  // One statement claims the try. The WHERE refuses a row whose lock is still running
  // (no row back → not allowed). The CASEs restart the run at 1 when an old lock has
  // expired, and set locked_until on the try that reaches MAX_FAILED_LOGINS. While
  // locked_until is NULL, `locked_until <= now()` is NULL, so the ELSE branches apply.
  const { rows } = await db.raw(
    `update users set
       failed_logins = case when locked_until <= now() then 1 else failed_logins + 1 end,
       locked_until  = case
         when (case when locked_until <= now() then 1 else failed_logins + 1 end) >= ? then now() + make_interval(mins => ?)
         when locked_until <= now() then null
         else locked_until end
     where id = ? and (locked_until is null or locked_until <= now())
     returning failed_logins >= ? as last_try`,
    [MAX_FAILED_LOGINS, minutes, userId, MAX_FAILED_LOGINS],
  );
  if (!rows.length) return { allowed: false, lastTry: false };
  return { allowed: true, lastTry: Boolean(rows[0].last_try) };
}

/**
 * A try that turned out right gives its slot back, and lifts the lock if it was the one
 * that set it. Nothing calls it at present: a right code at sign-in completes the
 * sign-in, and recordLogin clears the whole count (a re-check uses clearFailures).
 */
export async function refundAttempt(userId) {
  await db.raw(
    `update users set
       failed_logins = greatest(failed_logins - 1, 0),
       locked_until  = case when failed_logins >= ? then null else locked_until end
     where id = ? and failed_logins > 0`,
    [MAX_FAILED_LOGINS, userId],
  );
}

/** Audit a try refused because of a lock (it was never checked). */
export async function refusedAttempt(userId, req, reason = 'account locked') {
  await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: userId, reason, actorLabel: 'sign-in attempt' });
}

/**
 * Record a wrong code (already counted by startAttempt). By then the person has the
 * password, and the lock is what keeps them from walking the code space.
 * @param {{lastTry: boolean}} attempt what startAttempt returned for this try
 * @returns {Promise<{locked: boolean}>}
 */
export async function failAttempt(userId, req, reason, attempt) {
  await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: userId, reason, actorLabel: 'sign-in attempt' });
  // Re-read rather than trust lastTry alone: a parallel try that turned out right may
  // have refunded its slot and lifted the lock in the meantime.
  const row = attempt?.lastTry ? await db('users').where('id', userId).first('locked_until', db.raw('coalesce(locked_until > now(), false) as locked')) : null;
  const locked = Boolean(row?.locked);
  if (locked) {
    await audit(req, {
      action: 'auth.lockout',
      entityType: 'user',
      entityId: userId,
      after: { lockedMinutes: Math.round((new Date(row.locked_until) - Date.now()) / 60000), scope: 'code' },
      reason: `${MAX_FAILED_LOGINS} failed attempts`,
      actorLabel: 'system',
    });
    // Final polish R27: the owner and the admins hear of every lockout (not awaited, like
    // the password lockout's: the answer never waits on 1 + N emails).
    void sendSignInAlert(userId, { kind: 'lockout', reason: 'code', until: row.locked_until });
  } else if (attempt) {
    // A wrong code (or recovery code) after the right password: someone may know the
    // password. Not on a lockout, which sends its own alert.
    void sendSignInAlert(userId, { kind: 'wrong_code' });
  }
  return { locked };
}

// ---------------------------------------------------------------------------------
// Security alerts (final polish R27): on any lockout (wrong passwords from one place, or
// wrong sign-in codes) and on a wrong sign-in code after the right password, one email
// to the account's owner and one to every other active admin (category account: never
// suppressed). At most ALERTS_PER_HOUR alerts about one account in an hour, counted from
// the owner's emails in email_log (so it holds across instances); past it the tries are
// still audited and Activity shows them. Never throws: a sign-in answer must not depend
// on an email.

export const ALERTS_PER_HOUR = 3;
const OWNER_ALERTS = Object.freeze({ lockout: 'lockout_alert', wrong_code: 'wrong_code_alert' });
const ADMIN_ALERTS = Object.freeze({ lockout: 'lockout_alert_admin', wrong_code: 'wrong_code_alert_admin' });
const REASON_WORDS = Object.freeze({ password: 'word_password', code: 'word_code' });
const alertQueue = new Map();

/** Alerts about this account in the last hour (one owner email each). */
export async function recentSignInAlerts(userId) {
  const row = await db('email_log')
    .where({ related_type: 'user', related_id: String(userId) })
    .whereIn('template_key', Object.values(OWNER_ALERTS))
    .where('created_at', '>', db.raw("now() - interval '1 hour'"))
    .first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

/**
 * Queue one security alert about an account (R27): to the owner, then to every other
 * active admin. Called, never awaited, by authenticate and changePassword (password
 * lockout) and failAttempt (code lockout, or a wrong code after a right password).
 * @param {number} userId
 * @param {{kind: 'lockout'|'wrong_code', reason?: 'password'|'code', until?: Date|number}} alert
 * @returns {Promise<void>} settles when this alert is done; never rejects
 */
export function sendSignInAlert(userId, alert) {
  // One at a time per account on this instance, so a burst of tries counts the cap right.
  // Callers do not await it (the sign-in answer must not wait on email); it never rejects.
  const key = String(userId);
  const run = (alertQueue.get(key) ?? Promise.resolve()).then(() => deliverSignInAlert(userId, alert));
  const tail = run.catch(() => {});
  alertQueue.set(key, tail);
  tail.then(() => {
    if (alertQueue.get(key) === tail) alertQueue.delete(key);
  });
  return tail;
}

/**
 * Wait until every security alert this instance has started is done (sent, capped or
 * failed). For tests, which check email_log after a sign-in answer that no longer waits.
 */
export async function settleSignInAlerts() {
  while (alertQueue.size) await Promise.all([...alertQueue.values()]);
}

/**
 * The work behind sendSignInAlert. Checks the hourly cap, then sends the owner's email
 * and one per other active admin. Times are written in the staff time zone (the
 * staff_time_zone setting, Pacific/Guadalcanal in production). The lockout's reason
 * words ("wrong passwords", "wrong sign-in codes") come from the live CMS text of the
 * email templates, so an editor's wording is used. Links: the owner of a staff account
 * who got a wrong code is sent to Change password (someone may know it); everyone else to
 * /login; admins to the person's panel in Team, where Unlock now is.
 * @returns {Promise<{sent: boolean, capped?: boolean}>}
 */
async function deliverSignInAlert(userId, { kind, reason = 'password', until = null }) {
  try {
    if ((await recentSignInAlerts(userId)) >= ALERTS_PER_HOUR) {
      logger.info({ userId, kind }, 'sign-in: security alert not sent, over its hourly cap');
      return { sent: false, capped: true };
    }
    const user = await getUser(userId);
    if (!user) return { sent: false };
    const timeZone = (await getSetting('staff_time_zone')) || 'Pacific/Guadalcanal';
    const at = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
    const name = user.displayName || user.email;
    const fieldOnly = isFieldOnly(user);
    const data = { name };
    if (kind === 'lockout') {
      const { digestParts } = await import('./email.js');
      const word = `emails.${OWNER_ALERTS.lockout}.${REASON_WORDS[reason] ?? REASON_WORDS.password}`;
      const adminWord = `emails.${ADMIN_ALERTS.lockout}.${REASON_WORDS[reason] ?? REASON_WORDS.password}`;
      const words = await digestParts.liveTexts([word, adminWord], OWNER_ALERTS.lockout);
      data.reason = words.get(word);
      data.adminReason = words.get(adminWord);
      data.until = until ? at.format(new Date(until)) : at.format(new Date(Date.now() + LOCK_MINUTES * 60000));
    } else {
      data.when = at.format(new Date());
    }
    const ownerLink = kind === 'wrong_code' && !fieldOnly ? `${config.publicBaseUrl}/admin/settings/account/password` : `${config.publicBaseUrl}/login`;
    await sendEmail({
      to: user.email,
      templateKey: OWNER_ALERTS[kind],
      data: { name, link: ownerLink, ...(kind === 'lockout' ? { reason: data.reason, until: data.until } : { when: data.when }) },
      related: { type: 'user', id: Number(userId) },
    });
    const { rows: admins } = await db.raw(
      `select distinct u.email::text as email
         from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
        where u.status = 'active' and r.key = ? and u.id <> ?`,
      [ROLES.ADMIN, userId],
    );
    const adminLink = `${config.publicBaseUrl}/admin/team?person=${userId}#person`;
    for (const { email } of admins) {
      await sendEmail({
        to: email,
        templateKey: ADMIN_ALERTS[kind],
        data: { name, link: adminLink, ...(kind === 'lockout' ? { reason: data.adminReason, until: data.until } : { when: data.when }) },
        related: { type: 'user', id: Number(userId) },
      });
    }
    return { sent: true, capped: false };
  } catch (err) {
    logger.error({ err: { name: err?.name, message: err?.message }, userId, kind }, 'sign-in: could not send a security alert');
    return { sent: false };
  }
}

// ---------------------------------------------------------------------------------
// Unlock now (Team → person, final polish R27)

/**
 * What is holding this account back: the database's code lock (and its count), the
 * password locks this instance holds for it, and the account-wide ceiling.
 * @returns {Promise<{lockedUntil: Date|null, failedLogins: number, addressLocks: number, ceiling: boolean, codeLockouts: number, locked: boolean}>}
 */
export async function lockState(userId) {
  const row = await db('users').where('id', userId).first('failed_logins', 'locked_until', db.raw('coalesce(locked_until > now(), false) as locked'));
  if (!row) return { lockedUntil: null, failedLogins: 0, addressLocks: 0, ceiling: false, codeLockouts: 0, locked: false };
  const [failures, codeLockouts] = await Promise.all([wrongPasswords(userId), recentCodeLockouts(userId)]);
  const addressLocks = throttle.lockedAddresses(userId);
  const ceiling = failures >= ACCOUNT_PASSWORD_CEILING;
  const dbLocked = Boolean(row.locked);
  return {
    lockedUntil: dbLocked ? row.locked_until : null,
    failedLogins: Number(row.failed_logins ?? 0),
    addressLocks,
    ceiling,
    codeLockouts,
    locked: dbLocked || addressLocks > 0 || ceiling,
  };
}

/**
 * Unlock now: clear what can be cleared. The database-held locks (failed_logins,
 * locked_until; the account-wide ceiling count and the code-lock escalation start again
 * from this audit row) and this instance's in-memory per-address password locks. A
 * per-address lock held by another instance lapses on its own (at most its lock time).
 * Audited as auth.unlock with counts only.
 * @returns {Promise<{addressLocks: number, wasLocked: boolean}>}
 */
export async function unlockAccount(userId, req) {
  const before = await lockState(userId);
  await db('users').where('id', userId).update({ failed_logins: 0, locked_until: null });
  const addressLocks = throttle.clearAccount(userId);
  await audit(req, {
    action: 'auth.unlock',
    entityType: 'user',
    entityId: userId,
    before: { codeLocked: Boolean(before.lockedUntil), failedCodes: before.failedLogins, addressLocksHere: before.addressLocks, ceiling: before.ceiling, codeLockouts: before.codeLockouts },
    after: { codeLocked: false, failedCodes: 0, addressLocksHere: 0, ceiling: false, codeLockouts: 0 },
  });
  return { addressLocks, wasLocked: before.locked };
}

/** Is the account locked right now? */
export async function isLocked(userId) {
  const row = await db('users').where('id', userId).first(db.raw('coalesce(locked_until > now(), false) as locked'));
  return Boolean(row?.locked);
}

/**
 * A correct code during a re-check ends the run of failures (the lockout counts
 * consecutive failures), including a lock its own try set by being the fifth.
 */
export async function clearFailures(userId) {
  await db('users')
    .where('id', userId)
    .where((q) => q.where('failed_logins', '>', 0).orWhereNotNull('locked_until'))
    .update({ failed_logins: 0, locked_until: null });
}

// MFA re-checks (requireRecentMfa) by someone already signed in are counted per
// session, never against the account: the account-wide lock above must not stop a
// signed-in admin from confirming their code, and nothing a stranger does can add to a
// session's count. Five wrong codes end the session (routes/auth.js), so someone
// holding a borrowed or stolen session cannot keep guessing.

/** Claim one re-check try for this session; see signInThrottle.claim. */
export function startRecheck(req) {
  return throttle.claim(throttle.recheckKey(req));
}

/** Forget this session's re-check failures (a right code, or the session ended). */
export function clearRecheck(req) {
  throttle.clear(throttle.recheckKey(req));
}

/**
 * Audit a wrong re-check code; on the try that reached the limit, the lockout too.
 * @returns {Promise<{endSession: boolean}>}
 */
export async function failRecheck(userId, req, reason, attempt) {
  await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: userId, reason, actorLabel: 'sign-in attempt' });
  if (!attempt?.lastTry) return { endSession: false };
  await audit(req, {
    action: 'auth.lockout',
    entityType: 'user',
    entityId: userId,
    after: { scope: 'session' },
    reason: `${throttle.MAX_FAILURES} wrong codes while confirming a sign-in: that session was ended`,
    actorLabel: 'system',
  });
  return { endSession: true };
}

/**
 * The database half of a completed sign-in: clear the failure counter, stamp
 * last_login_at, audit auth.login_success. The session half is in routes/auth.js.
 * @param {number} userId
 * @param {import('express').Request} req
 * @param {'password'|'password+code'|'password+recovery_code'|'invite'|'invite+code'} method
 */
export async function recordLogin(userId, req, method) {
  if (req) throttle.clear(throttle.passwordKey(userId, req));
  await db('users').where('id', userId).update({ failed_logins: 0, locked_until: null, last_login_at: db.fn.now() });
  // ipHash: the client's network (IPv6 /56), so the password ceiling knows this place
  // again (Activity never shows it).
  const ipHash = networkHash(req);
  await audit(req, { action: 'auth.login_success', entityType: 'user', entityId: userId, actorUserId: userId, after: { method, ...(ipHash ? { ipHash } : {}) } });
}

// ---------------------------------------------------------------------------------
// MFA: TOTP secrets

const ENC_VERSION = 'v1';

/**
 * Encrypt a TOTP secret with AES-256-GCM under MFA_ENC_KEY (§15). The user id is the
 * additional authenticated data, so a ciphertext copied onto another account's row
 * fails to decrypt instead of handing that account someone else's codes. The version
 * prefix leaves room to rotate the key later.
 * @returns {string} 'v1.<iv>.<tag>.<ciphertext>' (base64url parts)
 */
export function encryptSecret(secret, userId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.mfaEncKey, iv);
  cipher.setAAD(Buffer.from(`user:${userId}`));
  const ct = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  return [ENC_VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

/** Inverse of encryptSecret; throws when the value was tampered with or the key is wrong. */
export function decryptSecret(enc, userId) {
  const [version, iv, tag, ct] = String(enc).split('.');
  if (version !== ENC_VERSION || !iv || !tag || !ct) throw new Error('Unrecognised MFA secret format');
  const decipher = createDecipheriv('aes-256-gcm', config.mfaEncKey, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(`user:${userId}`));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

/**
 * Which 30 s step a 6-digit code belongs to, if it matches the secret now (±1 step);
 * null otherwise. Malformed input is just "no". The step is what makes a code
 * single-use (verifyUserTotp).
 * @returns {number|null}
 */
export function totpStep(secret, code) {
  const token = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(token)) return null;
  try {
    const result = verifySync({ secret, token, epochTolerance: TOTP_TOLERANCE_SECONDS });
    return result.valid === true ? result.timeStep : null;
  } catch {
    return null;
  }
}

/** Does a 6-digit code match the secret now (±1 step)? */
export function checkTotp(secret, code) {
  return totpStep(secret, code) !== null;
}

/**
 * Begin enrolment: a fresh secret, encrypted for this user. The route keeps only this
 * ciphertext in the session until the person proves their app works, so the raw
 * secret is never stored anywhere, not even in the session table.
 * @param {{id: number}} user
 * @returns {string} secretEnc
 */
export function newMfaSecret(user) {
  return encryptSecret(generateSecret(), user.id);
}

/**
 * What the set-up page shows for a pending secret: the key grouped in fours for typing
 * by hand, and a QR code as a data: URL (the CSP allows data: images, and the secret
 * never travels in a request of its own).
 * @param {{id: number, email: string}} user
 * @param {string} secretEnc from newMfaSecret
 */
export async function enrolmentDetails(user, secretEnc) {
  const secret = decryptSecret(secretEnc, user.id);
  const otpauthUrl = generateURI({ issuer: TOTP_ISSUER, label: user.email, secret });
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: 'M', margin: 2, width: 240 });
  return { secret, secretGrouped: secret.match(/.{1,4}/g).join(' '), qrDataUrl };
}

/**
 * Check a code against the user's enrolled secret, and spend it. RFC 6238 §5.2: a
 * code is accepted at most once, so only a step later than the last one used counts.
 * The conditional UPDATE claims the step atomically, so the same code sent from two
 * pending sign-ins at once (an attacker replaying a phished code alongside the owner)
 * lets exactly one through. The cost: someone signing in on two devices within the
 * same 30 s waits for the next code.
 */
export async function verifyUserTotp(userId, code) {
  const row = await db('users').where({ id: userId, mfa_enabled: true }).first('mfa_secret_enc');
  if (!row?.mfa_secret_enc) return false;
  const step = totpStep(decryptSecret(row.mfa_secret_enc, userId), code);
  if (step === null) return false;
  const claimed = await db('users')
    .where({ id: userId, mfa_enabled: true })
    .whereRaw('coalesce(mfa_last_step, -1) < ?', [step])
    .update({ mfa_last_step: step });
  return claimed === 1;
}

// ---------------------------------------------------------------------------------
// MFA: recovery codes

// No 0/O, 1/I/L or U: codes are copied by hand from paper.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const CODE_LENGTH = 16;

/**
 * One code: 16 characters drawn with crypto.randomInt (no modulo bias) from the
 * 30-letter alphabet, about 78 bits, shown as XXXX-XXXX-XXXX-XXXX.
 */
function newRecoveryCode() {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s.match(/.{4}/g).join('-');
}

/** Upper-case, drop spaces and dashes; null when it cannot be a recovery code. */
export function normalizeRecoveryCode(input) {
  const s = String(input ?? '').toUpperCase().replace(/[\s-]+/g, '');
  if (s.length !== CODE_LENGTH || [...s].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return s;
}

// Stored form of a recovery code: SHA-256 of the normalised code (no dashes, upper case).
const hashCode = (normalized) => createHash('sha256').update(normalized).digest('hex');

/**
 * Delete the user's recovery codes (used or not) and insert ten new hashed ones, inside
 * the caller's transaction. Returns the plain codes: the only time they exist unhashed.
 */
async function replaceRecoveryCodes(trx, userId) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await trx('mfa_recovery_codes').where('user_id', userId).delete();
  await trx('mfa_recovery_codes').insert(codes.map((c) => ({ user_id: userId, code_hash: hashCode(normalizeRecoveryCode(c)) })));
  return codes;
}

/**
 * Finish enrolment: store the secret, turn MFA on and issue 10 new recovery codes.
 * The plain codes are returned once, for the page that shows them; only hashes are kept.
 * Only while MFA is off: a second request for the same set-up (a double-click on Turn
 * on sign-in codes whose twin got here first) gets null and changes nothing, so the
 * codes the first one shows are never replaced behind it, and there is one mfa.enrol.
 * @param {number} userId
 * @param {string} secretEnc
 * @param {object} req
 * @param {{step?: number|null}} [opts] the step of the code that proved the app works
 *   (from totpStep), spent here so that same code cannot sign in again (RFC 6238 §5.2)
 * @returns {Promise<string[]|null>} the recovery codes, formatted XXXX-XXXX-XXXX-XXXX,
 *   or null when MFA was already on
 */
export async function enableMfa(userId, secretEnc, req, { step = null } = {}) {
  // Fails loudly if the session's ciphertext does not belong to this user.
  decryptSecret(secretEnc, userId);
  return db.transaction(async (trx) => {
    // The WHERE is checked again on the row a concurrent twin committed, so of two at
    // once exactly one updates it.
    const done = await trx('users').where({ id: userId, mfa_enabled: false }).update({ mfa_enabled: true, mfa_secret_enc: secretEnc, mfa_last_step: step }).returning('id');
    if (!done.length) return null;
    const codes = await replaceRecoveryCodes(trx, userId);
    await audit(req, { action: 'mfa.enrol', entityType: 'user', entityId: userId, actorUserId: userId, after: { mfaEnabled: true, recoveryCodes: RECOVERY_CODE_COUNT } }, trx);
    return codes;
  });
}

/**
 * Spend a recovery code. The UPDATE … WHERE used_at IS NULL makes it single-use even
 * when the same code is submitted twice at once.
 * @returns {Promise<{ok: boolean, remaining: number}>}
 */
export async function useRecoveryCode(userId, input, req) {
  const normalized = normalizeRecoveryCode(input);
  if (!normalized) return { ok: false, remaining: await remainingRecoveryCodes(userId) };
  const used = await db('mfa_recovery_codes')
    .where({ user_id: userId, code_hash: hashCode(normalized) })
    .whereNull('used_at')
    .update({ used_at: db.fn.now() })
    .returning('id');
  const remaining = await remainingRecoveryCodes(userId);
  if (used.length) {
    await audit(req, { action: 'mfa.recovery_used', entityType: 'user', entityId: userId, actorUserId: userId, after: { remaining } });
  }
  return { ok: used.length > 0, remaining };
}

/** How many of the user's recovery codes are still unused (Settings shows "N of 10 left"). */
export async function remainingRecoveryCodes(userId) {
  const row = await db('mfa_recovery_codes').where('user_id', userId).whereNull('used_at').count({ n: '*' }).first();
  return Number(row?.n ?? 0);
}

/**
 * "Make new recovery codes" (Your account): replaces all 10, so printed old ones stop
 * working at once. Put requireRecentMfa in front of the route (§15).
 * @returns {Promise<string[]>} the new codes, to show once
 */
export async function regenerateRecoveryCodes(userId, req) {
  return db.transaction(async (trx) => {
    const row = await trx('users').where({ id: userId, mfa_enabled: true }).forUpdate().first('id');
    if (!row) throw new HttpError(409, 'mfa_not_enabled', 'Set up your sign-in code first.');
    const codes = await replaceRecoveryCodes(trx, userId);
    await audit(req, { action: 'mfa.recovery_regenerate', entityType: 'user', entityId: userId, after: { recoveryCodes: codes.length } }, trx);
    return codes;
  });
}

/**
 * Admin "Reset MFA" (§9.11): forget the secret and codes and end every session, so
 * the person enrols again at their next sign-in. The route must sit behind
 * requireRecentMfa (§15).
 */
export async function resetMfa(userId, req) {
  await db.transaction(async (trx) => {
    const before = await trx('users').where('id', userId).forUpdate().first('id', 'mfa_enabled');
    if (!before) throw new HttpError(404, 'not_found', 'That person was not found.');
    await trx('users').where('id', userId).update({ mfa_enabled: false, mfa_secret_enc: null, mfa_last_step: null });
    await trx('mfa_recovery_codes').where('user_id', userId).delete();
    await deleteSessions(trx, userId);
    await audit(req, { action: 'mfa.reset', entityType: 'user', entityId: userId, before: { mfaEnabled: before.mfa_enabled }, after: { mfaEnabled: false } }, trx);
  });
}

// ---------------------------------------------------------------------------------
// Sessions

/**
 * Delete every session of a user: signed-in ones (sess.userId, indexed) and ones
 * half-way through sign-in (sess.pending.userId). Their next request is signed out;
 * a phone's next sync gets 401 (§10.10).
 */
async function deleteSessions(q, userId, { exceptSid } = {}) {
  // The session table (connect-pg-simple) stores each session as json in `sess`;
  // userId is compared as text. exceptSid keeps the caller's own session (Change password).
  const id = String(userId);
  const { rowCount } = exceptSid
    ? await q.raw(`delete from "session" where (sess ->> 'userId' = ? or sess -> 'pending' ->> 'userId' = ?) and sid <> ?`, [id, id, String(exceptSid)])
    : await q.raw(`delete from "session" where sess ->> 'userId' = ? or sess -> 'pending' ->> 'userId' = ?`, [id, id]);
  return rowCount ?? 0;
}

/**
 * "Sign out all devices" (§9.11, lost phone §10.10).
 * @returns {Promise<number>} how many sessions ended
 */
export async function signOutEverywhere(userId, req) {
  return db.transaction(async (trx) => {
    const count = await deleteSessions(trx, userId);
    await audit(req, { action: 'user.sign_out_everywhere', entityType: 'user', entityId: userId, after: { sessionsEnded: count } }, trx);
    return count;
  });
}

// ---------------------------------------------------------------------------------
// Roles and status (Team screen, §9.11)

/** The roles rows for these keys; 400 unknown_role if any key has no row. */
async function roleIds(q, keys) {
  const rows = await q('roles').whereIn('key', keys).select('id', 'key');
  if (rows.length !== new Set(keys).size) throw new HttpError(400, 'unknown_role', 'One of those roles does not exist.');
  return rows;
}

// The owner runs the site alone (§1.3): removing or disabling the last admin would
// leave nobody able to invite, reset MFA or change settings, and the only way back
// would be the command line.
// Called inside the caller's transaction, before it revokes Admin or disables. It only
// matters when the target is an active admin; then at least one other active admin must
// exist, or 409 last_admin. Its callers (setUserRoles, setUserStatus) first take
// lockLastAdmin, so two transactions removing two different admins at the same instant
// run one after the other: the second counts after the first has committed and is refused.
async function assertAnotherAdmin(trx, userId) {
  const target = await getUser(userId, trx);
  if (!target?.roles.includes(ROLES.ADMIN) || target.status !== 'active') return;
  const row = await trx('users as u')
    .join('user_roles as ur', 'ur.user_id', 'u.id')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({ 'r.key': ROLES.ADMIN, 'u.status': 'active' })
    .whereNot('u.id', userId)
    .count({ n: '*' })
    .first();
  if (Number(row.n) === 0) throw new HttpError(409, 'last_admin', 'At least one active admin must remain.');
}

// One transaction-scoped advisory lock serializes every role and status change, taken as
// the transaction's first statement, before any users row lock. Locking only the
// target's row let two removals of two different admins each count the other and both
// commit (no admin left), and two admins removing each other deadlocked (40P01): each
// audit row and user_roles.granted_by needs a key-share lock on the other actor's users
// row, which the other transaction held FOR UPDATE. Role and status changes are rare, so
// waiting on one lock costs nothing that matters.
const lockLastAdmin = (trx) => trx.raw("select pg_advisory_xact_lock(hashtextextended('srca.users.last_admin', 0))");

// A role list from a form or invite: one to four known keys. A repeated key is harmless:
// setUserRoles de-duplicates, and roleIds returns one roles row per distinct key.
const rolesSchema = z.array(z.enum(ROLE_KEYS)).min(1).max(ROLE_KEYS.length);

/**
 * Replace a user's roles. Audits one user.role_grant / user.role_revoke per change.
 * Callers put requireRecentMfa in front (§15 "re-check MFA before a role change").
 *
 * A change also ends any open sign-up link for an existing account. "Send a new
 * sign-up link" copies the roles the person holds at that moment, and accepting a link
 * grants its roles; a link sent before a demotion would otherwise hand back the role
 * that was just removed. An admin who still wants the person to reset their password
 * sends a new link, which carries the new roles.
 */
export async function setUserRoles(userId, roles, req) {
  const wanted = [...new Set(rolesSchema.parse(roles))];
  return db.transaction(async (trx) => {
    await lockLastAdmin(trx);
    // Lock the account row so a role change and an invite acceptance for the same
    // person happen one after the other, never interleaved.
    const locked = await trx('users').where('id', userId).forUpdate().first('id');
    const user = locked ? await getUser(userId, trx) : null;
    if (!user) throw new HttpError(404, 'not_found', 'That person was not found.');
    const grant = wanted.filter((r) => !user.roles.includes(r));
    const revoke = user.roles.filter((r) => !wanted.includes(r));
    if (revoke.includes(ROLES.ADMIN)) await assertAnotherAdmin(trx, userId);
    if (grant.length) {
      const ids = await roleIds(trx, grant);
      await trx('user_roles').insert(ids.map((r) => ({ user_id: userId, role_id: r.id, granted_by: req?.user?.id ?? null }))).onConflict(['user_id', 'role_id']).ignore();
    }
    if (revoke.length) {
      const ids = await roleIds(trx, revoke);
      await trx('user_roles').where('user_id', userId).whereIn('role_id', ids.map((r) => r.id)).delete();
    }
    for (const role of grant) await audit(req, { action: 'user.role_grant', entityType: 'user', entityId: userId, before: { roles: user.roles }, after: { roles: wanted, role } }, trx);
    for (const role of revoke) await audit(req, { action: 'user.role_revoke', entityType: 'user', entityId: userId, before: { roles: user.roles }, after: { roles: wanted, role } }, trx);
    // An invited person's roles live on their invite and the Team screen changes them by
    // inviting again, so only links to existing accounts are ended here.
    if ((grant.length || revoke.length) && user.status !== 'invited') {
      await endOpenInvites(trx, req, user, { reason: 'roles changed' });
    }
    return getUser(userId, trx);
  });
}

/**
 * Disable (signs them out everywhere, §9.11) or re-enable an account. Disabling also
 * ends any open sign-up link: accepting one sets a new password, and a disabled person
 * must not be able to use it to let themselves back in.
 * @param {'active'|'disabled'} status
 */
export async function setUserStatus(userId, status, req) {
  if (!['active', 'disabled'].includes(status)) throw new HttpError(400, 'invalid_status');
  return db.transaction(async (trx) => {
    await lockLastAdmin(trx);
    const row = await trx('users').where('id', userId).forUpdate().first('id', 'email', 'status', 'password_hash');
    if (!row) throw new HttpError(404, 'not_found', 'That person was not found.');
    if (row.status === status) return getUser(userId, trx);
    // No password yet means they never accepted an invite: there is nothing to sign in
    // with, so "active" would be a lie. Disabling such an account is refused by the
    // database instead (CHECK users_active_needs_name_and_password: only an 'invited' row
    // may lack a name and password); Data → Tables turns that into a form message, and
    // Team offers Withdraw invite rather than Deactivate for invited people.
    if (status === 'active' && !row.password_hash) {
      throw new HttpError(409, 'invite_pending', 'This person has not accepted their invite yet. Send them a new invite instead.');
    }
    if (status === 'disabled') {
      await assertAnotherAdmin(trx, userId);
      await deleteSessions(trx, userId);
      await endOpenInvites(trx, req, row, { reason: 'account disabled' });
    }
    await trx('users').where('id', userId).update({ status });
    await audit(req, { action: status === 'disabled' ? 'user.disable' : 'user.enable', entityType: 'user', entityId: userId, before: { status: row.status }, after: { status } }, trx);
    return getUser(userId, trx);
  });
}

// ---------------------------------------------------------------------------------
// Invites (§9.11, §10.10)

// Stored form of an invite token (invites.token_hash). 256 random bits need no salt or
// slow hash: nobody can guess one, and a leaked table row cannot be turned back into a link.
const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

/**
 * End every open sign-up link for this person. The rows stay (expired now) so the
 * history of who was invited remains.
 * @param {{id: number, email: string}} user
 * @param {{audit?: boolean, reason?: string}} [opts] audit as user.invite_withdraw
 *   (off when a newer link simply replaces the old one)
 * @returns {Promise<number[]>} ids of the links that were still open
 */
async function endOpenInvites(trx, req, user, { audit: record = true, reason } = {}) {
  const ended = await trx('invites')
    .where('email', user.email)
    .whereNull('accepted_at')
    .where('expires_at', '>', trx.fn.now())
    .update({ expires_at: trx.fn.now() })
    .returning('id');
  const ids = ended.map((r) => r.id);
  if (ids.length && record) {
    await audit(req, { action: 'user.invite_withdraw', entityType: 'user', entityId: user.id, reason, after: { invites: ids } }, trx);
  }
  return ids;
}

/** The link that goes in the invite email (or is printed by scripts/create-admin.mjs). */
export function inviteUrl(token) {
  return `${config.publicBaseUrl}/invite/${token}`;
}

/**
 * Pull the token out of whatever someone pasted on "Have an invite?" (§10.10): the
 * whole link, the link without https://, or just the code.
 * @returns {string|null}
 */
export function extractInviteToken(input) {
  const s = String(input ?? '').trim();
  // A base64url token of 40-64 characters, either alone at the start or straight after
  // "/invite/", and ending at a slash, query, fragment, space or the end of the text.
  const m = /(?:^|\/invite\/)([A-Za-z0-9_-]{40,64})(?:[/?#\s]|$)/.exec(s);
  return m ? m[1] : null;
}

const inviteSchema = z.object({
  email: emailSchema,
  roles: rolesSchema,
  invitedBy: z.number().int().positive().nullish(),
  allowExisting: z.boolean().default(false),
  actorLabel: z.string().max(120).nullish(),
  skipRepeat: z.boolean().default(false),
});

// How long a new invite counts as "just sent" for skipRepeat: long enough for a
// double-click on a slow connection, short enough that a deliberate second try a
// minute later still goes out.
const INVITE_REPEAT_SECONDS = 60;

/**
 * The open invite this address was sent in the last INVITE_REPEAT_SECONDS with exactly
 * these roles, unless its email failed or was held (then a second try must go out), or
 * null.
 */
async function justSentInvite(trx, email, roles) {
  const recent = await trx('invites as i')
    .where('i.email', email)
    .whereNull('i.accepted_at')
    .where('i.expires_at', '>', trx.fn.now())
    .whereRaw('i.created_at > now() - make_interval(secs => ?)', [INVITE_REPEAT_SECONDS])
    .whereNotExists(function notDelivered() {
      this.select(1)
        .from('email_log as l')
        .where('l.related_type', 'invite')
        .whereRaw('l.related_id = i.id::text')
        .whereIn('l.status', ['failed', 'held']);
    })
    .orderBy('i.id', 'desc')
    .first('i.id', 'i.expires_at');
  if (!recent) return null;
  const held = await trx('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', recent.id).pluck('r.key');
  return [...held].sort().join() === [...new Set(roles)].sort().join() ? recent : null;
}

/**
 * Invite someone (§9.11): an invited user row (so the Team list shows them), a 7-day
 * token stored hashed, and the roles to grant on acceptance. Any earlier open invite
 * for the same email stops working, so only the newest link is live.
 *
 * Re-inviting a person who already has an account is refused unless allowExisting is
 * set (the command-line bootstrap and an admin's deliberate "send a new invite"): on
 * acceptance it replaces their password and MFA, which is the recovery route for a
 * forgotten password or a lost phone.
 *
 * skipRepeat (the Team screen's buttons): a double-click must not email a second link
 * and end the first. When this address already has an open invite from the last
 * INVITE_REPEAT_SECONDS with the same roles, and its email did not fail or wait, nothing
 * changes and the answer is {repeat: true} with no token: the caller sends no email. A
 * different set of roles (a corrected choice) still makes a new invite.
 *
 * Two invites for one address run one after the other (an advisory lock on the
 * address): FOR UPDATE can't lock a users row that doesn't exist yet, so two at once for
 * a new address would both insert it and the second would fail on users_email_key.
 *
 * The caller sends the email (services/email.js, "staff invite" template, §13).
 * @param {{email: string, roles: string[], invitedBy?: number|null, allowExisting?: boolean, actorLabel?: string, skipRepeat?: boolean}} input
 * @param {import('express').Request|null} req
 * @returns {Promise<{token: string|null, url: string|null, expiresAt: Date, inviteId: number, userId: number, repeat?: true}>}
 */
export async function createInvite(input, req) {
  const { email, roles, invitedBy, allowExisting, actorLabel, skipRepeat } = inviteSchema.parse({ ...input, email: normalizeEmail(input?.email) });
  const token = randomBytes(32).toString('base64url');
  return db.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.users.invite:${email}`]);
    let user = await trx('users').where('email', email).forUpdate().first('id', 'status');
    if (user && user.status !== 'invited' && !allowExisting) {
      throw new HttpError(409, 'user_exists', 'That person already has an account.');
    }
    // A link would let a disabled person choose a new password and walk back in.
    // Enabling the account is a separate, deliberate step (acceptInvite refuses too).
    if (user?.status === 'disabled') {
      throw new HttpError(409, 'account_disabled', 'This account is disabled. Enable it first, then send a new sign-up link.');
    }
    if (user && skipRepeat) {
      const recent = await justSentInvite(trx, email, roles);
      if (recent) return { repeat: true, token: null, url: null, expiresAt: recent.expires_at, inviteId: recent.id, userId: user.id };
    }
    if (!user) [user] = await trx('users').insert({ email, status: 'invited' }).returning(['id', 'status']);
    // invites.invited_by is required. The very first admin is created from the command
    // line with nobody to name, so their invite names themselves; the audit row below
    // records who really issued it ('command line').
    const inviter = invitedBy ?? req?.user?.id ?? user.id;
    // Only the newest link works. Not audited as a withdrawal: the user.invite row
    // below already says a new link replaced the old one.
    await endOpenInvites(trx, req, { id: user.id, email }, { audit: false });
    const [invite] = await trx('invites')
      .insert({ email, token_hash: hashToken(token), invited_by: inviter, expires_at: trx.raw('now() + make_interval(days => ?)', [INVITE_DAYS]) })
      .returning(['id', 'expires_at']);
    const ids = await roleIds(trx, roles);
    await trx('invite_roles').insert(ids.map((r) => ({ invite_id: invite.id, role_id: r.id })));
    await audit(req, { action: 'user.invite', entityType: 'user', entityId: user.id, actorLabel, after: { email, roles, expiresAt: invite.expires_at, existingAccount: user.status !== 'invited' } }, trx);
    return { token, url: inviteUrl(token), expiresAt: invite.expires_at, inviteId: invite.id, userId: user.id };
  });
}

/**
 * Withdraw every open invite for this person (Team screen): the links stop working at
 * once. The invite rows stay (expired now) so the history of who was invited remains.
 * @returns {Promise<number>} how many open links were ended
 */
export async function withdrawInvite(userId, req) {
  return db.transaction(async (trx) => {
    const user = await trx('users').where('id', userId).forUpdate().first('id', 'email');
    if (!user) throw new HttpError(404, 'not_found', 'That person was not found.');
    return (await endOpenInvites(trx, req, user)).length;
  });
}

/**
 * The hourly "expire invites" job (§12, src/jobs/auth.js). A link already stops working
 * the moment expires_at passes (findInvite compares it with now()), so an hour's delay
 * here can never leave a dead link usable; storing an "expired" flag would only be a
 * second copy of that comparison. What the job adds is the record: each link that ran
 * out unused gets one user.invite_expire row in Activity, so the owner can see who
 * never signed up and send a new link.
 *
 * Withdrawn and replaced links are not "expired": endOpenInvites moves their expires_at
 * to the moment they were ended, so only a link that lived its full INVITE_DAYS
 * (created_at and expires_at come from the same now() in createInvite) qualifies.
 * Idempotent: a link that already has its row is skipped, so a rerun after a restart
 * writes nothing new.
 * @returns {Promise<{expired: number}>}
 */
export async function expireInvites() {
  return db.transaction(async (trx) => {
    // Unaccepted links past their expiry that lived their full seven days, with no
    // user.invite_expire row yet for that invite id.
    const lapsed = await trx('invites as i')
      .join('users as u', 'u.email', 'i.email')
      .whereNull('i.accepted_at')
      .where('i.expires_at', '<=', trx.fn.now())
      .whereRaw('i.expires_at >= i.created_at + make_interval(days => ?)', [INVITE_DAYS])
      .whereNotExists(function alreadyRecorded() {
        this.select(1)
          .from('audit_log as a')
          .where('a.action', 'user.invite_expire')
          .where('a.entity_type', 'user')
          .whereRaw('a.entity_id = u.id::text')
          .whereRaw("(a.after ->> 'inviteId')::bigint = i.id");
      })
      .orderBy('i.id')
      .select('i.id', 'i.email', 'i.expires_at', 'u.id as user_id');
    for (const row of lapsed) {
      await audit(null, {
        action: 'user.invite_expire',
        entityType: 'user',
        entityId: row.user_id,
        actorLabel: 'system',
        after: { inviteId: row.id, email: row.email, expiredAt: row.expires_at },
      }, trx);
    }
    return { expired: lapsed.length };
  });
}

/**
 * Look up an invite by its token. 'disabled': the link is still in date but the account
 * it belongs to was disabled, so it cannot be used (see setUserStatus).
 * @returns {Promise<{state: 'open'|'expired'|'used'|'disabled'|'unknown', invite?: {id: number, email: string, roles: string[], expiresAt: Date}}>}
 */
export async function findInvite(token, q = db) {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(String(token ?? ''))) return { state: 'unknown' };
  // The invite row, its role keys gathered into an array, and the status of the account
  // with that email (if any). expired is decided by the database's clock, like every
  // other expiry, so app servers with drifting clocks agree.
  const row = await q('invites as i')
    .leftJoin('invite_roles as ir', 'ir.invite_id', 'i.id')
    .leftJoin('roles as r', 'r.id', 'ir.role_id')
    .leftJoin('users as u', 'u.email', 'i.email')
    .where('i.token_hash', hashToken(token))
    .groupBy('i.id', 'u.status')
    .first(
      'i.id', 'i.email', 'i.expires_at', 'i.accepted_at', 'i.invited_by', 'u.status as account_status',
      q.raw('i.expires_at <= now() as expired'),
      q.raw("coalesce(array_agg(r.key order by r.key) filter (where r.key is not null), '{}') as roles"),
    );
  if (!row) return { state: 'unknown' };
  const invite = { id: row.id, email: row.email, roles: row.roles, expiresAt: row.expires_at, invitedBy: row.invited_by };
  if (row.accepted_at) return { state: 'used', invite };
  if (row.expired) return { state: 'expired', invite };
  if (row.account_status === 'disabled') return { state: 'disabled', invite };
  return { state: 'open', invite };
}

/**
 * Accept an invite (§9.11): set the name and password, activate the account, grant the
 * invite's roles, and end any older sessions (when the invite replaced a lost password
 * or phone, those sessions belong to the old credentials). MFA enrolment follows in
 * the route. Throws 410 invite_invalid when the token is unknown, used or expired, or
 * the account was disabled, and 400 password_<reason> when the password fails §15.
 *
 * Granting the invite's roles is safe for an existing account because its links only
 * ever carry the roles it holds now: setUserRoles and setUserStatus end open links in
 * the same transaction as the change.
 * @returns {Promise<object>} the activated user
 */
export async function acceptInvite(token, { displayName, password }, req) {
  const name = String(displayName ?? '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 120) throw new HttpError(400, 'name_invalid', 'Please enter your name.');
  const invalid = () => new HttpError(410, 'invite_invalid', 'This invite link can no longer be used.');
  return db.transaction(async (trx) => {
    const peek = await findInvite(token, trx);
    if (peek.state !== 'open') throw invalid();
    // Locks are taken account row first, then invite rows, the same order as
    // createInvite, setUserRoles and setUserStatus, so a role change or a disable racing
    // this acceptance waits for it (or it for them) instead of deadlocking. The invite
    // lock also serialises two simultaneous acceptances of one link. Re-read after both.
    let user = await trx('users').where('email', peek.invite.email).forUpdate().first('id', 'status', 'mfa_enabled');
    await trx('invites').where('id', peek.invite.id).forUpdate().first('id');
    const found = await findInvite(token, trx);
    if (found.state !== 'open') throw invalid();
    const { invite } = found;
    const problem = passwordProblem(password, { email: invite.email });
    if (problem) throw new HttpError(400, `password_${problem}`, 'Please choose a different password.');

    if (!user) [user] = await trx('users').insert({ email: invite.email, status: 'invited' }).returning(['id', 'status', 'mfa_enabled']);
    const before = await getUser(user.id, trx);

    await trx('users').where('id', user.id).update({
      display_name: name,
      password_hash: await hashPassword(password),
      status: 'active',
      failed_logins: 0,
      locked_until: null,
      // New credentials mean new MFA: the invite may exist because the old phone is gone.
      mfa_enabled: false,
      mfa_secret_enc: null,
      mfa_last_step: null,
    });
    await trx('mfa_recovery_codes').where('user_id', user.id).delete();
    // The invite's roles become the account's (kept ones stay). granted_by is the
    // inviter, or NULL for the command-line bootstrap invite that names its own invitee.
    await trx.raw(
      `insert into user_roles (user_id, role_id, granted_by)
       select ?, ir.role_id, ? from invite_roles ir where ir.invite_id = ?
       on conflict (user_id, role_id) do nothing`,
      [user.id, invite.invitedBy === user.id ? null : invite.invitedBy, invite.id],
    );
    await trx('invites').where('id', invite.id).update({ accepted_at: trx.fn.now() });
    await deleteSessions(trx, user.id);

    const after = await getUser(user.id, trx);
    await audit(req, {
      action: 'user.invite_accept',
      entityType: 'user',
      entityId: user.id,
      actorUserId: user.id,
      before: { status: before.status, roles: before.roles, mfaEnabled: before.mfaEnabled },
      after: { status: after.status, roles: after.roles, displayName: after.displayName },
    }, trx);
    for (const role of after.roles.filter((r) => !before.roles.includes(r))) {
      await audit(req, { action: 'user.role_grant', entityType: 'user', entityId: user.id, actorUserId: user.id, after: { role, viaInvite: invite.id } }, trx);
    }
    return after;
  });
}

// ---------------------------------------------------------------------------------
// Settings → Your account and Team's Edit details (brief §2.6, §2.11)

/** A phone number as people write it: digits, spaces and + ( ) - . / (db CHECK users_phone_check). */
export const PHONE_PATTERN = /^[0-9+()./ -]{3,40}$/;
export const phoneSchema = z.preprocess(
  (v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v),
  z.string().regex(PHONE_PATTERN, 'Use digits, spaces and + ( ) - only, like +677 745 1123.').nullable(),
);
const displayNameSchema = z.string({ error: 'Enter a name.' }).trim().min(1, 'Enter a name.').max(120, 'A name is at most 120 characters.');

/**
 * The app a request is to, for "Last active": 'admin' for the staff site and its API,
 * 'field' for the field app and its API, null for anything else.
 * @param {string} path
 * @returns {'admin'|'field'|null}
 */
export function lastSeenAppFor(path) {
  const p = String(path ?? '');
  if (/^\/(api\/)?admin(\/|$)/.test(p)) return 'admin';
  if (/^\/(api\/)?field(\/|$)/.test(p)) return 'field';
  return null;
}

// "Last active" is written at most this often per session and app (touchLastSeen).
const SEEN_EVERY_MS = 5 * 60_000;

/** passwordProblem's codes in words (the same rules as choosing a password at sign-up). */
const PASSWORD_PROBLEM_WORDS = Object.freeze({
  too_short: `Your new password needs at least ${PASSWORD_MIN_LENGTH} characters.`,
  too_long: 'Your new password is too long. Use a shorter passphrase.',
  too_common: 'That password is too common or too easy to guess. Try a few unrelated words together.',
});

/**
 * Note when someone was last active and where (Team → People "Last active"), at most
 * once every 5 minutes per session and app, remembered in the session so there is no
 * extra read. Never throws: a missed stamp is not worth a failed page.
 * @param {import('express').Request} req
 * @param {{id: number}} user
 */
export async function touchLastSeen(req, user) {
  const app = lastSeenAppFor(req.originalUrl?.split('?')[0] ?? req.path);
  if (!app || !req.session || !user?.id) return;
  const seen = req.session.seen;
  if (seen?.app === app && Date.now() - seen.at < SEEN_EVERY_MS) return;
  req.session.seen = { app, at: Date.now() };
  try {
    await db('users').where({ id: user.id }).update({ last_seen_at: db.fn.now(), last_seen_app: app });
  } catch (err) {
    req.log?.warn?.({ err: { code: err?.code, message: err?.message } }, 'last active not recorded');
  }
}

/**
 * Change a name and phone (anyone, for themselves: Settings → Your account), or also an
 * email (an admin, for someone else: Team → Edit details). Audits user.update with the
 * changed column names, and the name and email before and after when they change; never
 * the phone number itself (personal data the log doesn't need).
 * @param {number} userId
 * @param {{displayName?: string, email?: string, phone?: string|null}} patch
 * @param {import('express').Request|null} req
 * @param {{byAdmin?: boolean, reason?: string}} [opts]
 * @returns {Promise<{changed: boolean}>}
 */
export async function updateUserDetails(userId, patch, req, { byAdmin = false, reason } = {}) {
  const shape = { displayName: displayNameSchema.optional(), phone: phoneSchema.optional() };
  if (byAdmin) shape.email = z.string({ error: 'Enter their email address.' }).trim().toLowerCase().min(1, 'Enter their email address.').max(254, 'That email address is too long.').pipe(z.email('Enter a full email address, like name@example.org.')).optional();
  const data = z.object(shape).parse(patch ?? {});
  return db.transaction(async (trx) => {
    const before = await trx('users').where({ id: userId }).forUpdate().first('id', 'email', 'display_name', 'phone', 'status');
    if (!before) throw new HttpError(404, 'not_found', 'That person was not found.');
    const cols = {};
    if (data.displayName !== undefined && data.displayName !== (before.display_name ?? '')) cols.display_name = data.displayName;
    if (data.phone !== undefined && (data.phone ?? null) !== (before.phone ?? null)) cols.phone = data.phone;
    if (data.email !== undefined && normalizeEmail(data.email) !== normalizeEmail(before.email)) {
      if (before.status === 'invited') throw new HttpError(409, 'invited_email', 'They haven’t accepted the invite yet. Withdraw it and invite the right address instead.', { field: 'email' });
      const taken = await trx('users').where('email', normalizeEmail(data.email)).whereNot('id', userId).first('id');
      if (taken) throw new HttpError(409, 'email_taken', 'Someone else already signs in with that email address.', { field: 'email' });
      cols.email = normalizeEmail(data.email);
    }
    if (!Object.keys(cols).length) return { changed: false };
    await trx('users').where({ id: userId }).update(cols);
    const b = {};
    const a = {};
    if (cols.display_name !== undefined) [b.displayName, a.displayName] = [before.display_name, cols.display_name];
    if (cols.email !== undefined) [b.email, a.email] = [before.email, cols.email];
    await audit(req, { action: 'user.update', entityType: 'user', entityId: userId, reason: reason ?? null, before: Object.keys(b).length ? b : null, after: { changed: Object.keys(cols), ...a } }, trx);
    // Invites are found by address: a sign-up link still open for the old address would,
    // once used, make a second account there with this person's roles (acceptInvite
    // creates the account when no one signs in with that address any more). It stops
    // working now, in the same transaction; send a new invite to the new address.
    if (cols.email !== undefined) {
      await endOpenInvites(trx, req, { id: userId, email: before.email }, { reason: 'Their email address was changed' });
    }
    return { changed: true };
  });
}

/**
 * Change your own password (Settings → Your account). The current password is checked
 * like a sign-in: on the worker thread (503 when busy), and a wrong one is counted on
 * the same per account and address counter as a wrong password at sign-in
 * (signInThrottle.js), so five lock this account for this address (doubling, like
 * sign-in) and never the account everywhere: the account-wide lock counts codes only.
 * The new one must pass the same rules as at sign-up, and every other session of the
 * person ends (this one stays).
 * Errors: 423 locked, 400 password_wrong (field current), 422 password_* (field password).
 * @param {number} userId
 * @param {{current: string, next: string}} input
 * @param {import('express').Request} req
 * @returns {Promise<{sessionsEnded: number}>}
 */
export async function changePassword(userId, { current, next }, req) {
  const row = await db('users').where({ id: userId, status: 'active' }).first('id', 'email', 'password_hash');
  if (!row?.password_hash) throw new HttpError(404, 'not_found', 'That account was not found.');
  const key = throttle.passwordKey(userId, req);
  const lockedError = () => {
    const minutes = Math.max(1, Math.ceil(((throttle.lockedUntil(key) ?? Date.now()) - Date.now()) / 60000));
    return new HttpError(423, 'locked', `Too many wrong tries. Wait ${minutes} minutes, then try again.`, { field: 'current' });
  };
  const attempt = throttle.claim(key);
  if (!attempt.allowed) {
    await burnPasswordCheck(current);
    await refusedAttempt(userId, req, 'locked for this address (change password)');
    throw lockedError();
  }
  let right;
  try {
    right = await checkPassword(current, row.password_hash);
  } catch (err) {
    throttle.refund(key, attempt); // never checked, so not a failure
    throw err;
  }
  if (right !== true) {
    await audit(req, { action: 'auth.login_failure', entityType: 'user', entityId: userId, reason: 'wrong current password (change password)', actorLabel: 'sign-in attempt' });
    if (attempt.lastTry && throttle.lockedUntil(key)) {
      // The same sign-in lock as five wrong passwords at /login, so it is audited and
      // alerted the same way (§127: the owner and every other admin hear of any lockout).
      // Not awaited, as in authenticate: the answer must not wait on email.
      await audit(req, {
        action: 'auth.lockout',
        entityType: 'user',
        entityId: userId,
        after: { lockedMinutes: Math.round((throttle.lockedUntil(key) - Date.now()) / 60000), scope: 'address' },
        reason: `${throttle.MAX_FAILURES} wrong passwords from one address`,
        actorLabel: 'system',
      });
      void sendSignInAlert(userId, { kind: 'lockout', reason: 'password', until: throttle.lockedUntil(key) });
      throw lockedError();
    }
    throw new HttpError(400, 'password_wrong', 'That isn’t your current password.', { field: 'current' });
  }
  throttle.refund(key, attempt);
  const problem = passwordProblem(next, { email: row.email });
  if (problem) throw new HttpError(422, `password_${problem}`, PASSWORD_PROBLEM_WORDS[problem], { field: 'password' });
  if (await checkPassword(next, row.password_hash)) {
    throw new HttpError(422, 'password_same', 'Choose a password different from your current one.', { field: 'password' });
  }
  const hash = await hashPassword(next);
  return db.transaction(async (trx) => {
    await trx('users').where({ id: userId }).update({ password_hash: hash });
    const sessionsEnded = await deleteSessions(trx, userId, { exceptSid: req?.sessionID });
    await audit(req, { action: 'user.password_change', entityType: 'user', entityId: userId, actorUserId: userId, after: { sessionsEnded } }, trx);
    return { sessionsEnded };
  });
}

/**
 * Move the sign-in code app to a new phone (Settings → Your account): the new secret
 * replaces the old one once a code from the new phone proves it. Recovery codes stay.
 * Put requireRecentMfa in front of the route.
 * @returns {Promise<{ok: boolean}>}
 */
export async function moveMfaApp(userId, secretEnc, code, req) {
  const secret = decryptSecret(secretEnc, userId);
  const step = totpStep(secret, code);
  if (step === null) return { ok: false };
  await db.transaction(async (trx) => {
    const row = await trx('users').where({ id: userId, mfa_enabled: true }).forUpdate().first('id');
    if (!row) throw new HttpError(409, 'mfa_not_enabled', 'Set up your sign-in code app first: you will be asked the next time you sign in.');
    await trx('users').where({ id: userId }).update({ mfa_secret_enc: secretEnc, mfa_last_step: step });
    await audit(req, { action: 'mfa.change_app', entityType: 'user', entityId: userId, actorUserId: userId, after: { mfaEnabled: true } }, trx);
  });
  return { ok: true };
}
