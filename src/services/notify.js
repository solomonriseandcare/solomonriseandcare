// Staff notification emails (base; the Inquiries package fills in the weekly summary
// and the 15-minute "entries to review" email).
//
// Who gets a staff email of a kind (services/preferences.js NOTIFY_KINDS): every active
// person who holds the kind's capability and has it switched on (or, never having
// chosen, whose role has it on by default), plus the team inbox
// (settings.notification_email) for team alerts. Addresses are de-duplicated without
// regard to case. When a team alert would reach nobody at all, every active admin gets
// it, so a new inquiry or a help message is never silently dropped.
//
// Emails go out after the transaction that created what they are about has committed
// (sendEmail never throws for a delivery problem; email_log keeps the record).

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { NOTIFY_KINDS, notifyDefault, notifyKind } from './preferences.js';
import { getSetting } from './settings.js';
import { sendEmail } from './email.js';

export { NOTIFY_KINDS } from './preferences.js';

/** The email template each kind sends (src/content/pages/emails.js). */
export const NOTIFY_TEMPLATES = Object.freeze({
  inquiries: 'inquiry_notification',
  entries: 'entries_to_review',
  field_help: 'field_help_notification',
  applications: 'application_notification',
  weekly_summary: 'overdue_digest',
});

/**
 * Who gets one staff email of `kind`.
 * @param {keyof typeof NOTIFY_KINDS} kind
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Array<{to: string, name: string|null, userId: number|null, roles: string[]}>>}
 */
export async function staffRecipients(kind, { trx } = {}) {
  const k = notifyKind(kind);
  if (!k) throw new Error(`Unknown notification kind "${kind}" (see src/services/preferences.js)`);
  const conn = trx ?? db;
  // k.column is one of the code-owned column names above, never request data.
  const { rows } = await conn.raw(
    `select u.id, u.email::text as email, u.display_name, array_agg(distinct r.key order by r.key) as roles,
            p.${k.column} as chosen
       from users u
       join user_roles ur on ur.user_id = u.id
       join roles r on r.id = ur.role_id
       left join user_preferences p on p.user_id = u.id
      where u.status = 'active'
      group by u.id, p.${k.column}
      order by u.id`,
  );
  const out = [];
  const seen = new Set();
  const add = (entry) => {
    const key = entry.to.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  for (const row of rows) {
    const roles = row.roles ?? [];
    if (!can({ roles }, k.capability)) continue;
    if (!(row.chosen ?? notifyDefault(kind, roles))) continue;
    add({ to: row.email, name: row.display_name ?? null, userId: Number(row.id), roles });
  }
  if (k.teamInbox) {
    const inbox = await getSetting('notification_email', trx ? { trx } : {});
    if (inbox) add({ to: inbox, name: null, userId: null, roles: [] });
    if (!out.length) {
      for (const row of rows) {
        if ((row.roles ?? []).includes('admin')) add({ to: row.email, name: row.display_name ?? null, userId: Number(row.id), roles: row.roles });
      }
    }
  }
  return out;
}

/**
 * Send a staff email of `kind` to everyone who gets it. Call after commit. Never throws:
 * a failure is logged and the result is the email_log statuses ('sent', 'logged',
 * 'failed') of what was tried.
 * @param {keyof typeof NOTIFY_KINDS} kind
 * @param {{data?: Record<string, string|number|null|undefined>, related?: {type: string, id: string|number}, templateKey?: string}} [opts]
 * @returns {Promise<string[]>}
 */
export async function notifyStaff(kind, { data = {}, related, templateKey } = {}) {
  try {
    const recipients = await staffRecipients(kind);
    const key = templateKey ?? NOTIFY_TEMPLATES[kind];
    const results = await Promise.all(recipients.map(({ to }) => sendEmail({ to, templateKey: key, data, related })));
    return results.map((r) => r.status);
  } catch (err) {
    logger.error({ err: { name: err?.name, code: err?.code, message: err?.message }, kind }, 'notify: could not send staff emails');
    return [];
  }
}

/**
 * The 15-minute "entries to review" email (job notify.entries). Base: sends nothing;
 * the Inquiries package fills it in (one email per 15-minute slot to opted-in
 * reviewers, idempotent through email_log).
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{sent: number}>}
 */
export async function sendEntriesNotice({ now = new Date() } = {}) {
  void now;
  return { sent: 0 };
}

/**
 * What Monday's weekly summary would say, per recipient, without sending. Base: nobody
 * yet; the Inquiries package fills it in.
 * @param {{now?: Date}} [opts]
 */
export async function buildWeeklySummary({ now = new Date() } = {}) {
  void now;
  return { date: null, days: 0, recipients: [] };
}

/**
 * Send the weekly summary. Base: sends nothing (digest.send still sends the overdue
 * digest until the Inquiries package switches it here).
 * @param {{now?: Date}} [opts]
 */
export async function sendWeeklySummary({ now = new Date() } = {}) {
  void now;
  return { date: null, sent: 0, skipped: 0, failed: 0 };
}
