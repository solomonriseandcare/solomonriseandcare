// The suppression list (final polish D5, R11, R15): addresses that asked SRCA to stop
// some emails, keyed by email_suppressions.email_hash = SHA-256 of the trimmed,
// lower-cased address (services/email-links.js emailHash). The hash is unkeyed, so the
// list survives a secret rotation and a contact's privacy delete (the privacy policy
// calls it pseudonymous): a person who asked to stop and is later deleted from the CRM
// still gets nothing.
//
// What a row stops, by the category of the email being sent (sendEmail checks it):
//   news             rows `all` and `news`
//   project_updates  rows `all`, `project_updates` for every project (project_id null),
//                    and `project_updates` for that project
//   automatic        rows `all` and `automatic`
// Nothing else is ever stopped by this table: `service` (a team's own University board
// application), `account` (invites, security alerts), `staff` (staff alerts, which use
// Settings → Notifications) and `personal` (a reply typed by staff).
//
// Sources: `link` (the page's buttons), `one_click` (a mail program's own unsubscribe
// button, RFC 8058), `staff` (Stop news in the contact panel), `mailto` (staff recorded
// an "unsubscribe" reply). Every unsubscribe is audited `email.unsubscribe` with ids only.
//
// Who calls it: services/email.js sendEmail (isSuppressed, before every suppressible
// email except an admin's own quarterly report test); src/routes/site/unsubscribe.js
// (applyUnsubscribe, from a link or a mail program's one-click POST); src/routes/admin/inquiries-email-prefs.js (Stop news,
// Record an unsubscribe request, a spoken yes that lifts a stop); the quarterly report's
// recipient query repeats the same rule in SQL (hashSql).
//
// Tables: email_suppressions (read and written; unique on email_hash, category,
// project_id with NULLS NOT DISTINCT, so "every project" is one row); crm_contacts
// (newsletter_opt_in turned off on a news stop); project_followers (through
// project-follow.js stopFollow); audit_log.
//
// Why a hash and not the address: the list must outlive the contact (a privacy delete
// removes the CRM row, but the person still asked to stop), yet it should not be a
// second copy of everyone's address. Anyone holding the address can still check it,
// which is exactly what sendEmail needs.

import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { emailHash } from './email-links.js';
import { stopFollow } from './project-follow.js';

export const SUPPRESSION_CATEGORIES = Object.freeze(['all', 'news', 'project_updates', 'automatic']);
export const SUPPRESSION_SOURCES = Object.freeze(['link', 'one_click', 'staff', 'mailto']);
/** The email categories this table can stop (src/content/pages/emails.js EMAIL_CATEGORIES). */
export const SUPPRESSIBLE_CATEGORIES = Object.freeze(['news', 'project_updates', 'automatic']);

const HASH = /^[0-9a-f]{64}$/;

/** SQL for the email_hash of a citext column, the same value emailHash() gives in JS. */
export const hashSql = (column) => `encode(sha256(convert_to(lower(btrim(${column}::text)), 'UTF8')), 'hex')`;

/**
 * Does the suppression list stop an email of this category to this address?
 * @param {{email?: string, emailHash?: string, category: string, projectId?: number|null}} input
 * @param {import('knex').Knex} [conn]
 * @returns {Promise<boolean>}
 */
export async function isSuppressed({ email, emailHash: hash, category, projectId = null }, conn = db) {
  if (!SUPPRESSIBLE_CATEGORIES.includes(category)) return false;
  const h = hash ?? emailHash(email);
  // One indexed lookup by hash: `all` always stops; otherwise the row of the same
  // category, and for a project update either the "every project" row (project_id
  // null) or the row for this project.
  const row = await conn('email_suppressions')
    .where({ email_hash: h })
    .where((q) => {
      q.where('category', 'all');
      if (category !== 'project_updates') q.orWhere('category', category);
      else
        q.orWhere((p) =>
          p.where('category', 'project_updates').where((x) => {
            x.whereNull('project_id');
            if (projectId) x.orWhere('project_id', Number(projectId));
          }),
        );
    })
    .first('id');
  return Boolean(row);
}

/**
 * What stops this address now, for the contact panel.
 * @param {string} hash
 * @param {import('knex').Knex} [conn]
 * @returns {Promise<Array<{id: number, category: string, projectId: number|null, source: string, createdAt: Date}>>}
 */
export async function suppressionsFor(hash, conn = db) {
  if (!HASH.test(hash)) return [];
  const rows = await conn('email_suppressions').where({ email_hash: hash }).orderBy('created_at').select('id', 'category', 'project_id', 'source', 'created_at');
  return rows.map((r) => ({ id: Number(r.id), category: r.category, projectId: r.project_id == null ? null : Number(r.project_id), source: r.source, createdAt: r.created_at }));
}

/**
 * Add one row (nothing happens when the same stop is already there).
 * @param {import('knex').Knex} conn
 * @param {{emailHash: string, category: string, projectId?: number|null, source: string}} input
 * @returns {Promise<{id: number, created: boolean}>}
 */
export async function suppress(conn, { emailHash: hash, category, projectId = null, source }) {
  if (!HASH.test(hash ?? '')) throw new TypeError('suppress needs an email hash');
  if (!SUPPRESSION_CATEGORIES.includes(category)) throw new TypeError(`Unknown suppression category "${category}"`);
  if (!SUPPRESSION_SOURCES.includes(source)) throw new TypeError(`Unknown suppression source "${source}"`);
  const pid = category === 'project_updates' && projectId ? Number(projectId) : null;
  // ON CONFLICT DO NOTHING on the NULLS NOT DISTINCT key: pressing the link twice, or a
  // one-click POST racing the page's button, keeps one row. RETURNING gives nothing on
  // a conflict, so the existing row is read for its id.
  const [row] = await conn('email_suppressions')
    .insert({ email_hash: hash, category, project_id: pid, source })
    .onConflict(['email_hash', 'category', 'project_id'])
    .ignore()
    .returning('id');
  if (row) return { id: Number(row.id), created: true };
  const q = conn('email_suppressions').where({ email_hash: hash, category });
  const existing = await (pid ? q.where('project_id', pid) : q.whereNull('project_id')).first('id');
  return { id: Number(existing.id), created: false };
}

/**
 * Contacts (crm_contacts) whose own address has this hash. The hash is computed in SQL
 * (hashSql) because only the hash is known here (a link carries no address).
 * @param {import('knex').Knex} conn
 * @param {string} hash
 * @returns {Promise<number[]>}
 */
export async function contactIdsWithHash(conn, hash) {
  const rows = await conn('crm_contacts').whereNotNull('email').whereRaw(`${hashSql('email')} = ?`, [hash]).select('id');
  return rows.map((r) => Number(r.id));
}

/**
 * Apply an unsubscribe (inside the caller's transaction): add the suppression, and
 * when it covers news, set newsletter_opt_in = false for every person with that
 * address (D5); when it covers project updates, stop their follows (one project or
 * all). Audited `email.unsubscribe` with ids and counts only, never the address.
 * @param {import('knex').Knex.Transaction} trx
 * @param {{emailHash: string, category: 'all'|'news'|'project_updates'|'automatic', projectId?: number|null,
 *   source: 'link'|'one_click'|'staff'|'mailto'}} input
 * @param {{req?: import('express').Request, user?: object|null, audited?: boolean}} [opts]
 *   audited: false when the caller writes its own audit row (staff in the contact
 *   panel write `crm.news_consent`)
 * A project-update stop for a project that was deleted for good (purged from Recently
 * deleted, while its emails' links stay valid for 400 days) has nothing left to stop:
 * its follows went with it (cascade) and no update about it can be sent, so no row is
 * written (email_suppressions.project_id references projects) and the answer is
 * `suppressionId: null`; the visitor is still told it is done.
 * @returns {Promise<{suppressionId: number|null, created: boolean, newsStopped: number, followsStopped: number}>}
 */
export async function applyUnsubscribe(trx, { emailHash: hash, category, projectId = null, source }, { req, user, audited = true } = {}) {
  const pid = category === 'project_updates' && projectId ? Number(projectId) : null;
  // FOR SHARE: the project cannot be purged between this check and the insert.
  if (pid && !(await trx('projects').where({ id: pid }).forShare().first('id'))) {
    return { suppressionId: null, created: false, newsStopped: 0, followsStopped: 0 };
  }
  const { id, created } = await suppress(trx, { emailHash: hash, category, projectId: pid, source });
  // Every person with this address, on any contact record: one address that asked to
  // stop is stopped everywhere it appears.
  const contacts = await contactIdsWithHash(trx, hash);
  let newsStopped = 0;
  let followsStopped = 0;
  if (contacts.length && (category === 'all' || category === 'news')) {
    newsStopped = await trx('crm_contacts').whereIn('id', contacts).where('newsletter_opt_in', true).update({ newsletter_opt_in: false, updated_at: trx.fn.now() });
  }
  if (contacts.length && (category === 'all' || category === 'project_updates')) {
    for (const contactId of contacts) {
      followsStopped += await stopFollow(trx, { contactId, projectId: pid, reason: user ? 'staff' : 'unsubscribe' }, { req, user });
    }
  }
  // A repeat press that changed nothing writes no audit row.
  if (audited && (created || newsStopped || followsStopped)) {
    await audit(
      auditRequest(req ?? null, user ?? null),
      {
        action: 'email.unsubscribe',
        entityType: 'email_suppression',
        entityId: id,
        after: { category, projectId: pid, source, contactIds: contacts, newsStopped, followsStopped },
      },
      trx,
    );
  }
  return { suppressionId: id, created, newsStopped, followsStopped };
}

/**
 * The person asked for news again (staff confirm it in the contact panel, R15): the
 * stops that cover news (`news`, `all`) are removed. An `all` stop also covered
 * automatic emails and project updates, which the person did not ask to restart, so
 * those two are kept as their own rows (source `staff`).
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} hash
 * @returns {Promise<{removed: number}>}
 */
export async function liftNewsSuppression(trx, hash) {
  const rows = await trx('email_suppressions').where({ email_hash: hash }).whereIn('category', ['news', 'all']).del().returning('category');
  if (rows.some((r) => r.category === 'all')) {
    await suppress(trx, { emailHash: hash, category: 'automatic', source: 'staff' });
    await suppress(trx, { emailHash: hash, category: 'project_updates', source: 'staff' });
  }
  return { removed: rows.length };
}
