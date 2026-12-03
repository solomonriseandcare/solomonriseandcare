// The links in emails that stop emails (final polish D5, R11): an opaque token in
// /unsubscribe/<token>.
//
// A token is AES-256-GCM over a small binary payload, so the address it was made for
// never appears in the URL, not even as a readable hash, and nobody can change what a
// token stops (another category, another project, another person) without the key:
//
//   public  (a person who wrote in, a follower, a news reader)
//     version, type, category (news | project_updates | automatic), SHA-256 of the
//     trimmed, lower-cased address (email_suppressions.email_hash), project id or 0,
//     issue day
//   staff   (one staff alert for one account)
//     version, type, alert kind (services/preferences.js NOTIFY_KINDS), user id,
//     issue day
//
// The key is derived with HKDF from EMAIL_LINK_SECRET, or, when that optional secret is
// unset, from SESSION_SECRET with a different fixed label, so the app still starts and
// links still work; setting EMAIL_LINK_SECRET means rotating SESSION_SECRET no longer
// breaks links already sent (hand-over). Tokens are valid for 400 days and refused unread
// when longer than 256 characters. A staff token can only ever turn off one staff alert
// for one account: account mail (invites, security alerts) has no token at all.
//
// Who calls it: services/email.js unsubscribeFor makes the tokens (makePublicToken,
// makeStaffToken, unsubscribeUrl) for the line after every email's footer and the
// List-Unsubscribe header; src/routes/site/unsubscribe.js reads them (readToken);
// services/email-suppress.js and the contact panel use emailHash. No table is read or
// written here: a token carries everything it means, so the link works without a
// database row per email.
//
// Why encryption and not a signed id: a signed token would still show the hash (or the
// id) to anyone who sees the link, and a hash of an address can be guessed by hashing
// likely addresses. AES-GCM both hides the payload and proves it was made here (the auth
// tag), with one key.
//
// Payload layouts (big-endian, byte offsets):
//   public (47 bytes): 0 version | 1 type | 2 category code | 3-34 SHA-256 of the address
//                      | 35-42 project id (0 = none) | 43-46 issue day (days since 1970, UTC)
//   staff  (15 bytes): 0 version | 1 type | 2 alert kind code | 3-10 user id
//                      | 11-14 issue day
// The token itself is base64url(iv 12 bytes | ciphertext | auth tag 16 bytes), about
// 100 characters for a public link.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import config from '../config.js';

/** Tokens longer than this are refused without being decoded. */
export const MAX_TOKEN_LENGTH = 256;
/** How long a link keeps working. */
export const TOKEN_VALID_DAYS = 400;
/** Where the link points (src/routes/site/unsubscribe.js). */
export const UNSUBSCRIBE_PATH = '/unsubscribe';

const VERSION = 1;
const TYPE_PUBLIC = 1;
const TYPE_STAFF = 2;
const AAD = Buffer.from('srca:unsubscribe-link:v1');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DAY_MS = 86_400_000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+$/;

/** The categories a public link can stop (email_suppressions.category, without `all`). */
export const PUBLIC_LINK_CATEGORIES = Object.freeze(['news', 'project_updates', 'automatic']);
// Fixed codes: never reorder or reuse one, or links already sent would change meaning.
const CATEGORY_CODES = Object.freeze({ news: 1, project_updates: 2, automatic: 3 });
const STAFF_KIND_CODES = Object.freeze({ inquiries: 1, entries: 2, field_help: 3, applications: 4, weekly_summary: 5 });
/** The staff alerts a staff link can turn off (services/preferences.js NOTIFY_KINDS). */
export const STAFF_LINK_KINDS = Object.freeze(Object.keys(STAFF_KIND_CODES));
const byCode = (codes) => new Map(Object.entries(codes).map(([k, v]) => [v, k]));
const CATEGORY_BY_CODE = byCode(CATEGORY_CODES);
const KIND_BY_CODE = byCode(STAFF_KIND_CODES);

// The derived key and the secret it came from: derived again only if the secret in
// config changes (tests swap it; production never does while running).
let cachedKey = null;
let cachedFrom = null;

/**
 * The 32-byte AES key, derived once per secret. HKDF with a fixed label per source, so
 * the key made from SESSION_SECRET is never the same bytes as the session's own use of
 * that secret, and switching to EMAIL_LINK_SECRET is a clean change of key (links made
 * before the switch stop working, so it is best set before the first emails go out).
 */
function linkKey() {
  const secret = config.emailLinkSecret ?? config.sessionSecret;
  if (cachedKey && cachedFrom === secret) return cachedKey;
  const info = config.emailLinkSecret ? 'srca:email-links:v1' : 'srca:email-links:from-session-secret:v1';
  cachedKey = Buffer.from(hkdfSync('sha256', Buffer.from(String(secret)), Buffer.alloc(0), Buffer.from(info), 32));
  cachedFrom = secret;
  return cachedKey;
}

/**
 * The suppression list's key for an address: SHA-256 (hex) of the trimmed, lower-cased
 * address. Unkeyed on purpose, so it survives a secret rotation and a contact's privacy
 * delete (the privacy policy calls it pseudonymous).
 * @param {string} email
 * @returns {string} 64 hex characters
 */
export function emailHash(email) {
  return createHash('sha256').update(String(email ?? '').trim().toLowerCase(), 'utf8').digest('hex');
}

// Whole UTC days since 1970: a token only needs day precision for its 400-day life.
const dayOf = (now) => Math.floor(new Date(now).getTime() / DAY_MS);

/**
 * Encrypt a payload into a token. Exported for tests that need a well-sealed token
 * with a payload the makers below refuse (an unknown category, an old version).
 * @param {Buffer} payload
 * @returns {string}
 */
export function sealPayload(payload) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', linkKey(), iv);
  cipher.setAAD(AAD);
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64url');
}

/**
 * Decrypt a token and check its auth tag. Returns the plain payload, or null for
 * anything that is not a token sealed with this key (wrong shape, too short, tampered,
 * another key). The shape and length checks come first, so junk never reaches the
 * cipher. The AAD label ties tokens to this one use: bytes sealed for another purpose
 * with the same key would not open here.
 * @param {string} token
 * @returns {Buffer|null}
 */
function openToken(token) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !TOKEN_SHAPE.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES + 3) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', linkKey(), raw.subarray(0, IV_BYTES));
    decipher.setAAD(AAD);
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

// A database id: a positive safe integer, or null.
const positiveId = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * A link for a person who wrote in, follows a project or gets news.
 * @param {{email: string, category: 'news'|'project_updates'|'automatic', projectId?: number|null, now?: Date|number}} input
 * @returns {string}
 */
export function makePublicToken({ email, category, projectId = null, now = Date.now() }) {
  const code = CATEGORY_CODES[category];
  if (!code) throw new TypeError(`No unsubscribe link for category "${category}"`);
  const pid = projectId == null ? 0 : positiveId(projectId);
  if (pid === null) throw new TypeError('makePublicToken: not a project id');
  if (pid && category !== 'project_updates') throw new TypeError('makePublicToken: a project only for project updates');
  const payload = Buffer.alloc(47);
  payload.writeUInt8(VERSION, 0);
  payload.writeUInt8(TYPE_PUBLIC, 1);
  payload.writeUInt8(code, 2);
  Buffer.from(emailHash(email), 'hex').copy(payload, 3);
  payload.writeBigUInt64BE(BigInt(pid), 35);
  payload.writeUInt32BE(dayOf(now), 43);
  return sealPayload(payload);
}

/**
 * A link that turns off one staff alert for one account.
 * @param {{userId: number, kind: string, now?: Date|number}} input
 * @returns {string}
 */
export function makeStaffToken({ userId, kind, now = Date.now() }) {
  const code = STAFF_KIND_CODES[kind];
  const uid = positiveId(userId);
  if (!code) throw new TypeError(`No staff link for alert "${kind}"`);
  if (!uid) throw new TypeError('makeStaffToken: not a user id');
  const payload = Buffer.alloc(15);
  payload.writeUInt8(VERSION, 0);
  payload.writeUInt8(TYPE_STAFF, 1);
  payload.writeUInt8(code, 2);
  payload.writeBigUInt64BE(BigInt(uid), 3);
  payload.writeUInt32BE(dayOf(now), 11);
  return sealPayload(payload);
}

/**
 * What a token stops, or null for anything that is not a current, untampered token of
 * a known kind (too long, malformed, another key, an unknown category or kind, older
 * than 400 days, from the future). Every refusal is the same null.
 * @param {string} token
 * @param {{now?: Date|number}} [opts]
 * @returns {null | {type: 'public', category: string, emailHash: string, projectId: number|null, issuedDay: number}
 *   | {type: 'staff', kind: string, userId: number, issuedDay: number}}
 */
export function readToken(token, { now = Date.now() } = {}) {
  const p = openToken(token);
  if (!p || p.readUInt8(0) !== VERSION) return null;
  const type = p.readUInt8(1);
  const today = dayOf(now);
  // Issued today or earlier (a token "from the future" can only come from a wrong
  // clock or a forged payload) and no more than TOKEN_VALID_DAYS ago.
  const fresh = (day) => day <= today && today - day <= TOKEN_VALID_DAYS;
  // The exact payload length is checked with the type, so a staff payload can never be
  // read as a public one or the other way round.
  if (type === TYPE_PUBLIC && p.length === 47) {
    const category = CATEGORY_BY_CODE.get(p.readUInt8(2));
    const pid = Number(p.readBigUInt64BE(35));
    const issuedDay = p.readUInt32BE(43);
    if (!category || !fresh(issuedDay) || !Number.isSafeInteger(pid)) return null;
    if (pid && category !== 'project_updates') return null;
    return { type: 'public', category, emailHash: p.subarray(3, 35).toString('hex'), projectId: pid || null, issuedDay };
  }
  if (type === TYPE_STAFF && p.length === 15) {
    const kind = KIND_BY_CODE.get(p.readUInt8(2));
    const userId = Number(p.readBigUInt64BE(3));
    const issuedDay = p.readUInt32BE(11);
    if (!kind || !fresh(issuedDay) || !positiveId(userId)) return null;
    return { type: 'staff', kind, userId, issuedDay };
  }
  return null;
}

/**
 * The full address of a link, on the public origin (D5: config.publicOrigin).
 * @param {string} token
 */
export function unsubscribeUrl(token) {
  return `${config.publicOrigin}${UNSUBSCRIBE_PATH}/${token}`;
}
