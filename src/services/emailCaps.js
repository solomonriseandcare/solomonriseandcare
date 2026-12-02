// Caps on the emails a stranger can make SRCA send (harden notes SB-6 and F5).
//
// The inquiry auto-reply, the applicant confirmations and the portal-link email go to
// whatever address was typed into a public form, and every inquiry or application also
// alerts staff (services/notify.js).
// The forms' rate limits are per instance and per IP (middleware/rateLimits.js), so a
// script with many addresses could still have SRCA's DKIM-signed mail sent to one
// victim over and over, or burn the SES quota and sending reputation the whole
// organization depends on, or flood the staff inbox. These caps are counted from
// email_log, the record every send already writes, so they hold across instances and
// restarts:
//
//   per address  the same template to the same address, within the window;
//   overall      the template to anyone, within the window.
//
// The staff alerts (new inquiry, field app help, entries to review, new application:
// notify.js NOTIFY_TEMPLATES without the weekly summary) share one per-person budget,
// counted across all four: at most 30 an hour to each person, whatever they are about.
// Separate budgets would let a flood of two forms fill an inbox twice as fast. Past it,
// the sidebar badges and the lists are the place to look (and something is flooding a
// form); the Monday summary is never capped.
//
// Staff replies (crm_reply: Inquiries → Reply, a contact's Email) are capped too
// (finding SC-8). Signed-in staff have no rate limit, and an editor can add any address
// to a contact and send it free text, so a stolen editor session could otherwise send
// unlimited DKIM-signed SRCA email to anyone. 20 a day to one address and 60 an hour in
// all is far above a real day of replies. A capped reply is refused with nothing saved
// (crm.js sendContactEmail), so staff can try again later.
//
// Over a cap the email is simply not sent (sendEmail answers status 'capped' and writes
// no email_log row); whatever it was about (the inquiry, the application) is stored as
// usual and staff see it in the CRM or on the University board. The numbers are far
// above SRCA's real traffic (a few inquiries a day): someone who writes in twice in a
// day still gets both replies, and only a flood is cut off.
//
// Off in the test environment unless a test turns them on (setEmailCapsForTests): test
// files send hundreds of inquiries within the hour and assert on each auto-reply.

import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';

/** The staff alert templates that share one per-person budget (see above). */
export const STAFF_ALERT_TEMPLATES = Object.freeze(['inquiry_notification', 'field_help_notification', 'entries_to_review', 'application_notification']);
const STAFF_ALERTS = Object.freeze({ perAddress: Object.freeze({ max: 30, hours: 1 }), sharedWith: STAFF_ALERT_TEMPLATES });

/**
 * template key → { perAddress?: {max, hours}, overall?: {max, hours}, sharedWith?: keys }.
 * sharedWith: the templates whose sends count together toward this cap (default: the
 * template alone). Only counted sends ('sent', and 'logged' in log mode) use up a cap;
 * a failed attempt delivered nothing.
 */
export const EMAIL_CAPS = Object.freeze({
  inquiry_auto_reply: { perAddress: { max: 2, hours: 24 }, overall: { max: 40, hours: 1 } },
  applicant_confirmation: { perAddress: { max: 5, hours: 24 }, overall: { max: 40, hours: 1 } },
  submission_confirmation: { perAddress: { max: 5, hours: 24 }, overall: { max: 40, hours: 1 } },
  portal_link: { perAddress: { max: 6, hours: 24 }, overall: { max: 40, hours: 1 } },
  crm_reply: { perAddress: { max: 20, hours: 24 }, overall: { max: 60, hours: 1 } },
  // An admin alert a stranger can set off by guessing passwords for many accounts (one
  // per account per day already, services/users.js): bursts are capped per admin.
  sign_in_alert: { perAddress: { max: 10, hours: 1 } },
  ...Object.fromEntries(STAFF_ALERT_TEMPLATES.map((key) => [key, STAFF_ALERTS])),
});

let enabled = !config.isTest;

/** Turn the caps on or off (tests only). */
export function setEmailCapsForTests(on) {
  enabled = Boolean(on);
}

/**
 * Would sending this template to this address go over a cap?
 * @param {string} templateKey
 * @param {string} to
 * @param {import('knex').Knex} [conn]
 * @returns {Promise<null|'per_address'|'overall'>} null when it may be sent
 */
export async function emailCapReached(templateKey, to, conn = db) {
  const cap = enabled ? EMAIL_CAPS[templateKey] : null;
  if (!cap) return null;
  const hours = Math.max(cap.perAddress?.hours ?? 0, cap.overall?.hours ?? 0);
  const templates = cap.sharedWith ?? [templateKey];
  try {
    // ix_email_log_created_at limits the scan to the window; to_email is citext, so
    // the address matches whatever its capitals.
    const { rows } = await conn.raw(
      `select count(*) filter (where to_email = ? and created_at > now() - make_interval(hours => ?))::int as to_address,
              count(*) filter (where created_at > now() - make_interval(hours => ?))::int as overall
         from email_log
        where template_key in (${templates.map(() => '?').join(', ')}) and status <> 'failed' and created_at > now() - make_interval(hours => ?)`,
      [to, cap.perAddress?.hours ?? 0, cap.overall?.hours ?? 0, ...templates, hours],
    );
    const { to_address: toAddress, overall } = rows[0];
    if (cap.perAddress && toAddress >= cap.perAddress.max) return 'per_address';
    if (cap.overall && overall >= cap.overall.max) return 'overall';
    return null;
  } catch (err) {
    // The count is a guard, not the email's purpose: if it can't be read, send.
    logger.warn({ err, templateKey }, 'email: could not check the sending cap');
    return null;
  }
}
