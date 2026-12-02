// Caps on the emails a stranger can make SRCA send (harden notes SB-6 and F5).
//
// The inquiry auto-reply, the applicant confirmations and the portal-link email go to
// whatever address was typed into a public form, and every inquiry also notifies staff.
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

/**
 * template key → { perAddress?: {max, hours}, overall?: {max, hours} }. Only counted
 * sends ('sent', and 'logged' in log mode) use up a cap; a failed attempt delivered
 * nothing.
 */
export const EMAIL_CAPS = Object.freeze({
  inquiry_auto_reply: { perAddress: { max: 2, hours: 24 }, overall: { max: 40, hours: 1 } },
  applicant_confirmation: { perAddress: { max: 5, hours: 24 }, overall: { max: 40, hours: 1 } },
  submission_confirmation: { perAddress: { max: 5, hours: 24 }, overall: { max: 40, hours: 1 } },
  portal_link: { perAddress: { max: 6, hours: 24 }, overall: { max: 40, hours: 1 } },
  // To staff: at most 30 an hour to each person; past that, the CRM list is the place
  // to look (and something is flooding the form).
  inquiry_notification: { perAddress: { max: 30, hours: 1 } },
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
  try {
    // ix_email_log_created_at limits the scan to the window; to_email is citext, so
    // the address matches whatever its capitals.
    const { rows } = await conn.raw(
      `select count(*) filter (where to_email = ? and created_at > now() - make_interval(hours => ?))::int as to_address,
              count(*) filter (where created_at > now() - make_interval(hours => ?))::int as overall
         from email_log
        where template_key = ? and status <> 'failed' and created_at > now() - make_interval(hours => ?)`,
      [to, cap.perAddress?.hours ?? 0, cap.overall?.hours ?? 0, templateKey, hours],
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
