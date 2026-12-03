// Spam controls for the public forms (§15 "Spam"): the inquiry form now, the
// university application form in phase 7 ("spam controls as for inquiries", §9.10).
//
//   - a visually hidden honeypot field named "website": people never see it, form-
//     filling scripts fill it;
//   - a signed timestamp from when the form was rendered: a submission under 3 s is a
//     script, one over 24 h is a replay of a harvested form;
//   - at most 3 links in a message;
//   - an identical message within 10 minutes is ignored (a database check, so it
//     lives with the inquiry intake in services/crm.js; the window is defined here);
//   - one rule of our own (§15 threat model, "spam and abuse"): a link in the name
//     box. The auto-reply greets the visitor by that name, so a script that types a
//     link there and someone else's address would make SRCA email its link to a
//     stranger. People never put a web address in their name, so this costs nobody
//     a reply; crm.js also keeps anything that doesn't read like a name out of the
//     greeting, for the links this pattern doesn't count.
//
// None of these refuse a submission outright. A visitor (or a script) always sees the
// same "thank you", and suspected spam is stored with is_spam and a reason for the
// Spam filter, never deleted (§15), so a real person caught by a rule is still found
// by staff. Telling a script which rule it broke would only teach it to retry.
//
// The timestamp is signed with an HMAC rather than kept in the session: it costs no
// session row, works on every instance behind the load balancer (they share
// SESSION_SECRET), and a script cannot backdate it without the key.
//
// Who calls this file: src/routes/site/inquiries.js (signRenderTime for the form's
// hidden field, spamCheck on POST, checkRenderTime when a send-back keeps the stamp),
// src/routes/site/universities.js (the University application, same rules),
// services/crm.js (SPAM_RULES.duplicateWindowMinutes, spamReasonText) and
// services/crm-model.js (SPAM_REASONS, to show staff the sentence only). Pure
// functions: no database, no I/O.
//
// Rotating SESSION_SECRET makes every form opened before the rotation arrive with a
// 'bad_timestamp' stamp, so those few messages land in Spam (still kept, still found).

import { createHmac, timingSafeEqual } from 'node:crypto';
import config from '../config.js';

/** The rules' fixed values: field names the form uses, and the limits. */
export const SPAM_RULES = Object.freeze({
  honeypotField: 'website',
  timestampField: 'form_ts',
  minFillMs: 3_000,
  maxAgeMs: 24 * 60 * 60 * 1000,
  maxLinks: 3,
  duplicateWindowMinutes: 10,
});

/**
 * Reasons stored in inquiries.spam_reason. Plain words because the CRM's Spam filter
 * shows them to staff deciding whether to mark an inquiry "not spam" (§9.4).
 */
export const SPAM_REASONS = Object.freeze({
  honeypot: 'Filled in the hidden "website" field that people never see',
  missing_timestamp: 'Sent without the form’s time stamp',
  bad_timestamp: 'The form’s time stamp was altered',
  too_fast: 'Sent less than 3 seconds after the form opened',
  expired: 'Sent more than 24 hours after the form opened',
  too_many_links: 'The message contains more than 3 links',
  link_in_name: 'A web address was typed into the name box',
  repeated_message: 'The same message arrived from another address within 10 minutes',
});

// Domain separation: the same secret also signs session cookies, so the MAC input is
// prefixed to make a form stamp useless as anything else (and the reverse).
const MAC_CONTEXT = 'srca:form-render-time:v1';

/** HMAC-SHA256 of the render time, base64url (43 characters). */
function mac(ms) {
  return createHmac('sha256', config.sessionSecret).update(MAC_CONTEXT).update('\0').update(String(ms)).digest('base64url');
}

/**
 * The value for the hidden timestamp field, made when the form is rendered.
 * @param {number} [now] epoch ms (tests pass an earlier time to skip the 3 s wait)
 * @returns {string} "<ms>.<signature>"
 */
export function signRenderTime(now = Date.now()) {
  const ms = Math.floor(now);
  return `${ms}.${mac(ms)}`;
}

/**
 * Check a submitted timestamp.
 * @param {unknown} value the submitted form_ts
 * @param {number} [now] epoch ms
 * @returns {null | 'missing_timestamp' | 'bad_timestamp' | 'too_fast' | 'expired'} null when acceptable
 */
export function checkRenderTime(value, now = Date.now()) {
  if (typeof value !== 'string' || value === '') return 'missing_timestamp';
  // The exact shape signRenderTime makes; anything else was not made by this server.
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) return 'bad_timestamp';
  const ms = Number(m[1]);
  const given = Buffer.from(m[2]);
  const expected = Buffer.from(mac(ms));
  // timingSafeEqual compares in constant time, so response timing does not reveal how
  // much of a forged signature was right. It needs equal lengths, checked first.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'bad_timestamp';
  const age = now - ms;
  // A stamp from the future can only come from clock skew between instances; treat a
  // small one as "just rendered" (too fast), never as valid.
  if (age < SPAM_RULES.minFillMs) return 'too_fast';
  if (age > SPAM_RULES.maxAgeMs) return 'expired';
  return null;
}

// What a spammer's link looks like in plain text: a scheme, a "www." host, or the
// HTML/BBCode markup link-spam tools paste into every text box. Bare "example.org"
// mentions are not counted: people name websites in passing, and a bare domain is not
// clickable in the CRM or in an email. The g flag makes match() return every hit.
const LINK =/\bhttps?:\/\/|\bwww\.[a-z0-9-]|<a\s[^>]*href|\[url[=\]]/gi;

/**
 * How many links a text contains.
 * @param {string} text
 * @returns {number}
 */
export function countLinks(text) {
  return (String(text ?? '').match(LINK) ?? []).length;
}

/**
 * The rules that need only the submitted fields (the duplicate-message rule needs the
 * database and is applied by the intake). First match wins, most certain first.
 * @param {{ honeypot?: unknown, timestamp?: unknown, text?: string, name?: string }} input
 *   name: the sender's name, when the form emails them a greeting (optional)
 * @param {number} [now] epoch ms
 * @returns {null | keyof typeof SPAM_REASONS} the reason key, or null when none applies
 */
export function spamCheck({ honeypot, timestamp, text, name }, now = Date.now()) {
  // The honeypot: any non-blank text, or any non-string value (a repeated field arrives
  // as an array), counts as filled. A missing field (undefined) is fine.
  if (typeof honeypot === 'string' ? honeypot.trim() !== '' : honeypot != null) return 'honeypot';
  const stamp = checkRenderTime(timestamp, now);
  if (stamp) return stamp;
  if (countLinks(name) > 0) return 'link_in_name';
  if (countLinks(text) > SPAM_RULES.maxLinks) return 'too_many_links';
  return null;
}

/**
 * The stored spam_reason for a reason key: the key first, so the CRM can filter on it,
 * then the plain sentence staff read. Cut to 200 characters, the column's limit.
 * @param {keyof typeof SPAM_REASONS} key
 */
export function spamReasonText(key) {
  return `${key}: ${SPAM_REASONS[key]}`.slice(0, 200);
}
