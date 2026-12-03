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
// Final polish (R11, R12, R14, R27):
//   - the security alerts (lockout and wrong-code alerts, to the person and to admins)
//     at most 3 an hour per account they are about (`perRelated`: the email_log
//     related row, which the sender sets to the account), and 3 an hour to one address
//     when no account is named. Category `account`: never suppressed, but capped, so a
//     stranger guessing passwords cannot flood an inbox;
//   - project updates 3 a day to one address (one email per project per evening, so a
//     person following three projects gets all three) and 200 an hour in all. "A day"
//     is a 20-hour window (PROJECT_UPDATE_WINDOW_HOURS), shorter than the 24 hours
//     between two evening runs: with 24 hours, yesterday's sends (a few hundred
//     milliseconds into that run) would still count at the same moment of today's run.
//     The job (services/project-follow.js) sends the most-behind follows first, so a
//     follower of four projects gets the capped one first the next evening;
//   - the quarterly report: per hour, the report's own throttle (1 a second by
//     default, 3,600 an hour), and a daily ceiling (QUARTERLY_DAILY_MAX) that leaves at
//     least half of SES's 24-hour quota for account mail even at the quota SRCA will be
//     given out of the sandbox (Julian's checklist reads the real Max24HourSend). A
//     capped report recipient is retried later by the report's job (only sent/logged
//     count as done).
// Only counted sends ('sent', and 'logged' in log mode) use up a cap: a suppressed or
// held email delivered nothing.
//
// Off in the test environment unless a test turns them on (setEmailCapsForTests): test
// files send hundreds of inquiries within the hour and assert on each auto-reply.
//
// Who calls it: only services/email.js sendEmail (emailCapReached, before anything is
// rendered or sent). Reads email_log; writes nothing. A template not listed in
// EMAIL_CAPS (invites, decisions, replies to field help, …) has no cap.
//
// How the answer is used: sendEmail returns { status: 'capped', cap } and the caller
// decides. Most callers just carry on (the thing the email was about is saved); the
// quarterly report loop and the project update job leave the person for a later run.

import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';

/** The staff alert templates that share one per-person budget (see above). */
export const STAFF_ALERT_TEMPLATES = Object.freeze(['inquiry_notification', 'field_help_notification', 'entries_to_review', 'application_notification']);
const STAFF_ALERTS = Object.freeze({ perAddress: Object.freeze({ max: 30, hours: 1 }), sharedWith: STAFF_ALERT_TEMPLATES });

/** R27's security alerts: at most 3 an hour about one account (and to one address). */
export const SECURITY_ALERT_TEMPLATES = Object.freeze(['lockout_alert', 'lockout_alert_admin', 'wrong_code_alert', 'wrong_code_alert_admin']);
/**
 * The quarterly report's daily ceiling: half of 50,000, the 24-hour quota SES gives a
 * production account by default, so account mail always keeps the other half.
 */
export const QUARTERLY_DAILY_MAX = 25_000;
/** Per hour: the report's default throttle of one email a second (R14). */
export const QUARTERLY_HOURLY_MAX = 3_600;
/**
 * The project updates' per-address window: shorter than the 24 hours between two runs
 * of the evening job (18:00 staff time), so one run's sends never count in the next.
 */
export const PROJECT_UPDATE_WINDOW_HOURS = 20;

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
  // The person's and the admins' copies count separately (each is about one account),
  // and the lockout and wrong-code alerts of one copy count together.
  lockout_alert: { perRelated: { max: 3, hours: 1 }, perAddress: { max: 3, hours: 1 }, sharedWith: ['lockout_alert', 'wrong_code_alert'] },
  wrong_code_alert: { perRelated: { max: 3, hours: 1 }, perAddress: { max: 3, hours: 1 }, sharedWith: ['lockout_alert', 'wrong_code_alert'] },
  lockout_alert_admin: { perRelated: { max: 3, hours: 1 }, sharedWith: ['lockout_alert_admin', 'wrong_code_alert_admin'] },
  wrong_code_alert_admin: { perRelated: { max: 3, hours: 1 }, sharedWith: ['lockout_alert_admin', 'wrong_code_alert_admin'] },
  project_update: { perAddress: { max: 3, hours: PROJECT_UPDATE_WINDOW_HOURS }, overall: { max: 200, hours: 1 } },
  quarterly_report: { perAddress: { max: 2, hours: 24 }, overall: { max: QUARTERLY_HOURLY_MAX, hours: 1 }, daily: { max: QUARTERLY_DAILY_MAX, hours: 24 } },
});

// On everywhere except NODE_ENV=test (see the header).
let enabled = !config.isTest;

/** Turn the caps on or off (tests only). */
export function setEmailCapsForTests(on) {
  enabled = Boolean(on);
}

/**
 * Would sending this template to this address go over a cap?
 * @param {string} templateKey
 * @param {string} to
 * @param {{related?: {type: string, id: string|number}, conn?: import('knex').Knex}|import('knex').Knex} [opts]
 *   related: what the email is about (the per-account caps of the security alerts)
 * @returns {Promise<null|'per_address'|'per_related'|'overall'|'daily'>} null when it may be sent
 */
export async function emailCapReached(templateKey, to, opts = {}) {
  // An older call shape passed the connection itself as the third argument.
  const { related = null, conn = db } = typeof opts === 'function' ? { conn: opts } : (opts ?? {});
  const cap = enabled ? EMAIL_CAPS[templateKey] : null;
  if (!cap) return null;
  const perRelated = cap.perRelated && related ? cap.perRelated : null;
  // Without an account named, the per-account cap counts per address instead.
  const perAddress = cap.perAddress ?? (cap.perRelated && !related ? cap.perRelated : null);
  // The widest window of the caps in play: the outer WHERE reads only that much of
  // email_log, and each count's FILTER narrows to its own window.
  const hours = Math.max(perAddress?.hours ?? 0, perRelated?.hours ?? 0, cap.overall?.hours ?? 0, cap.daily?.hours ?? 0);
  const templates = cap.sharedWith ?? [templateKey];
  try {
    // One query, four counts. Placeholders only: the template keys come from this file
    // and the address is bound, never spliced in. A window of 0 hours (a cap not in
    // play) counts nothing, and that count is never compared below.
    // ix_email_log_created_at limits the scan to the window; to_email is citext, so
    // the address matches whatever its capitals.
    const { rows } = await conn.raw(
      `select count(*) filter (where to_email = ? and created_at > now() - make_interval(hours => ?))::int as to_address,
              count(*) filter (where related_type is not distinct from ? and related_id is not distinct from ?
                                 and created_at > now() - make_interval(hours => ?))::int as related,
              count(*) filter (where created_at > now() - make_interval(hours => ?))::int as overall,
              count(*) filter (where created_at > now() - make_interval(hours => ?))::int as daily
         from email_log
        where template_key in (${templates.map(() => '?').join(', ')}) and status in ('sent', 'logged') and created_at > now() - make_interval(hours => ?)`,
      [
        to,
        perAddress?.hours ?? 0,
        related?.type ?? null,
        related ? String(related.id) : null,
        perRelated?.hours ?? 0,
        cap.overall?.hours ?? 0,
        cap.daily?.hours ?? 0,
        ...templates,
        hours,
      ],
    );
    const r = rows[0];
    if (perAddress && r.to_address >= perAddress.max) return 'per_address';
    if (perRelated && r.related >= perRelated.max) return 'per_related';
    if (cap.overall && r.overall >= cap.overall.max) return 'overall';
    if (cap.daily && r.daily >= cap.daily.max) return 'daily';
    return null;
  } catch (err) {
    // The count is a guard, not the email's purpose: if it can't be read, send.
    logger.warn({ err, templateKey }, 'email: could not check the sending cap');
    return null;
  }
}
