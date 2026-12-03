// The audit trail (§15). Every auditable event becomes one row in audit_log, which is
// append-only at the database level: srca_app has SELECT and INSERT on it and nothing
// else (db/schema.sql), so neither a bug nor an injected query can rewrite history.
// This module therefore only ever inserts.
//
// Who calls it: nearly every service that changes something (content, projects, field
// entries, CRM, settings, users, exports…), the sign-in routes for every attempt, and
// the jobs (with req = null). Activity history (services/activity.js) reads the rows
// back for admins, and services/users.js reads them to count wrong passwords and earlier
// lockouts. Privacy: no row stores an IP address (only hashIp's salted hash), and
// credential-named keys are masked; sign-in failures never record the typed email.

import { createHash } from 'node:crypto';
import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';

// Mirrors the CHECK on audit_log.action, so a malformed name fails here with a clear
// message instead of as a constraint violation that aborts the caller's transaction.
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

const eventSchema = z.object({
  action: z.string().regex(ACTION, 'audit actions are dotted lower-case names, e.g. "content.publish"'),
  entityType: z.string().max(60).nullish(),
  entityId: z.union([z.string(), z.number(), z.bigint()]).nullish(),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
  reason: z.string().nullish(),
  actorLabel: z.string().nullish(),
  actorUserId: z.number().int().positive().nullish(),
});

// Defence in depth: callers are told never to put secrets in before/after, but a
// whole-row snapshot of `users` or `invites` would carry hashes. Any key that names a
// credential is masked wherever it appears in the snapshot. File checksums (sha256)
// are not credentials and stay visible.
const SECRET_KEY = /(password|secret|token|code_hash|_enc$)/i;

/**
 * A JSON-safe copy of a before/after snapshot: credential-named keys masked, bigints and
 * dates as strings, buffers as their size, anything nested deeper than 8 cut short.
 */
function scrub(value, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (depth > 8) return '[truncated]';
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : scrub(v, depth + 1);
    return out;
  }
  return value;
}

// jsonb values are sent as JSON text: node-pg would turn a top-level JS array into a
// Postgres array literal, which jsonb rejects.
const toJsonb = (value) => (value === undefined || value === null ? null : JSON.stringify(scrub(value)));

// Cut text to a column's width (null stays null), so a long reason or label never makes
// the insert, and with it the caller's whole transaction, fail.
const clip = (text, max) => (text == null ? null : String(text).slice(0, max));

/**
 * Salted SHA-256 of an IP address (§15 "store IP addresses only as salted SHA-256
 * hashes"). Shared with every other table that records an ip_hash (inquiries), so the
 * same visitor hashes to the same value everywhere and spam can be correlated without
 * ever storing the address. Null when there is no address (scripts, jobs).
 * @param {string|null|undefined} ip
 * @returns {string|null} 64 hex characters
 */
export function hashIp(ip) {
  if (!ip) return null;
  return createHash('sha256').update(config.ipHashSalt).update('\0').update(String(ip)).digest('hex');
}

/**
 * Record an auditable event (§15 lists which). Pass the transaction that made the
 * change as `trx` so the audit row commits or rolls back with it: an audit entry for
 * a change that never happened, or a change with no entry, both break the trail.
 *
 * Actor: the signed-in user (req.user) unless `actorUserId` says otherwise (sign-in
 * itself happens before req.user exists). Without a user the row is labelled with
 * `actorLabel`, or 'anonymous' for web requests and 'system' for jobs and scripts,
 * because the table requires one or the other.
 *
 * @param {import('express').Request|null} req  null for jobs and scripts; when given,
 *   the actor, hashed IP and request id are taken from it
 * @param {object} event
 * @param {string} event.action        dotted name, e.g. 'content.publish', 'crm.export_csv'
 * @param {string} [event.entityType]  e.g. 'content_block', 'map_pin', 'user'
 * @param {string|number} [event.entityId]
 * @param {object|null} [event.before] snapshot before the change (credential keys are masked)
 * @param {object|null} [event.after]  snapshot after the change (credential keys are masked)
 * @param {string} [event.reason]      user-supplied reason, e.g. for a withdrawal
 * @param {string} [event.actorLabel]  for non-user actors: 'system', 'applicant #12'
 * @param {number} [event.actorUserId] overrides req.user (e.g. the user who just signed in)
 * @param {import('knex').Knex.Transaction} [trx]
 * @returns {Promise<void>}
 */
export async function audit(req, event, trx) {
  const e = eventSchema.parse(event);
  const actorUserId = e.actorUserId ?? req?.user?.id ?? null;
  // req.actorLabel exists only on scriptRequest()'s stand-in (Express never sets it).
  const actorLabel = e.actorLabel ?? req?.actorLabel ?? (actorUserId ? null : req ? 'anonymous' : 'system');
  await (trx ?? db)('audit_log').insert({
    actor_user_id: actorUserId,
    actor_label: clip(actorLabel, 120),
    action: e.action,
    entity_type: e.entityType ?? null,
    entity_id: e.entityId == null ? null : clip(e.entityId, 120),
    before: toJsonb(e.before),
    after: toJsonb(e.after),
    reason: clip(e.reason, 1000),
    ip_hash: req ? hashIp(req.ip) : null,
    request_id: clip(req?.id, 100),
  });
}

/**
 * The request a command-line script hands to services that take `{ req }`, e.g.
 * scripts/load-client-content.mjs publishing SRCA's text and photos. There is no
 * signed-in user and no IP address; every audit row a service writes with it carries
 * `label` instead of 'system' (like create-admin's 'command line (create-admin)'), so
 * Activity shows what the change came from. Services that need a staff member for
 * anything else (an uploader, a version's author) record none.
 * @param {string} label e.g. 'command line (client content)'
 */
export function scriptRequest(label) {
  if (typeof label !== 'string' || !label.trim()) throw new Error('scriptRequest needs a label for the audit log');
  return { user: null, actorLabel: label, id: null, ip: null, headers: {}, get: () => undefined };
}

export default audit;
