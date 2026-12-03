// Staff notification emails: who gets each kind, the alerts sent as things happen, the
// 15-minute "entries to review" email and the Monday summary (Inquiries, brief 2.5/2.11).
//
// Who gets a staff email of a kind (services/preferences.js NOTIFY_KINDS): every active
// person who holds the kind's capability and has it switched on (or, never having
// chosen, whose role has it on by default), plus the team inbox
// (settings.notification_email) for team alerts. Addresses are de-duplicated without
// regard to case. When a team alert would reach nobody at all, every active admin gets
// it, so a new inquiry or a help message is never silently dropped.
//
// Emails go out after the transaction that created what they are about has committed
// (sendEmail never throws for a delivery problem; email_log keeps the record). Every
// alert below (all but the weekly summary) shares one per-person budget, at most 30 an
// hour to each person (services/emailCaps.js STAFF_ALERT_TEMPLATES); sendEmail answers
// 'capped' past it and sends nothing.
//
// Who calls it: services/crm.js alertStaff (a new inquiry), the field app's Contact us
// (field help), the university board (a new application) through notifyStaff; the jobs
// in src/jobs/email.js run sendEntriesNotice (every 15 minutes), sendWeeklySummary
// (Mondays 08:00 staff time) and retryWeeklySummary (hourly at :30: a held or failed
// summary, the same staff day only).
//
// Tables read: users, user_roles, roles, user_preferences (who gets what), settings
// (the team inbox address), field_reports and media (entries waiting), inquiries and
// inquiry_types, applications, v_checkins and projects (the summary's counts),
// email_log (what already went out for a slot or a Monday). Nothing is written here
// except through sendEmail (email_log).
//
// Privacy: no staff email repeats what a visitor wrote. Alerts point to the staff site;
// the summary lists inquiries by number, kind and dates only, and projects by name.
// Drafts, projects in Recently deleted and (unless example data is shown) example rows
// are never counted.

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { NOTIFY_KINDS, notifyDefault, notifyKind } from './preferences.js';
import { getSetting } from './settings.js';
import { sendEmail } from './email.js';
import { BADGE_SOURCES, ENTRIES_WAITING_WHERE, INQUIRIES_WAITING_WHERE } from './badges.js';
import { liveProjectSql } from './project-state.js';

/**
 * Who may get the Monday summary (final polish D4): holders of the Dashboard's
 * capability. The kind's own capability (services/preferences.js NOTIFY_KINDS
 * weekly_summary) is dashboard.view too; this second filter keeps a Website editor out
 * even if the two ever drift apart.
 */
export const WEEKLY_SUMMARY_CAPABILITY = 'dashboard.view';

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
  // One row per active user with their role keys and their own choice for this kind
  // (null when they never chose, which means the role's default below).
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
  // De-duplicated by lower-cased address: a person whose address is also the team inbox
  // gets one copy, as themselves (the first added), so it keeps their own off link.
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
    // Nobody at all: every active admin, even one who switched this kind off, so a team
    // alert is never silently dropped.
    if (!out.length) {
      for (const row of rows) {
        if ((row.roles ?? []).includes('admin')) add({ to: row.email, name: row.display_name ?? null, userId: Number(row.id), roles: row.roles });
      }
    }
  }
  return out;
}

/**
 * The staff unsubscribe line's target (email-mail R11): an account's own off link, or the
 * team inbox's line when the recipient is the shared inbox (no account).
 * @param {number|null|undefined} userId
 */
function staffLine(userId) {
  return userId ? { userId } : { teamInbox: true };
}

/**
 * Send a staff email of `kind` to everyone who gets it. Call after commit. Never throws:
 * a failure is logged and the result is the statuses ('sent', 'logged', 'failed', or
 * 'capped' for a person over the hourly staff alert cap) of what was tried, in
 * staffRecipients order.
 * @param {keyof typeof NOTIFY_KINDS} kind
 * @param {{data?: Record<string, string|number|null|undefined>, related?: {type: string, id: string|number}, templateKey?: string}} [opts]
 * @returns {Promise<string[]>}
 */
export async function notifyStaff(kind, { data = {}, related, templateKey } = {}) {
  try {
    const recipients = await staffRecipients(kind);
    const key = templateKey ?? NOTIFY_TEMPLATES[kind];
    const results = await Promise.all(recipients.map(({ to, userId }) => sendEmail({ to, templateKey: key, data, related, unsubscribe: staffLine(userId) })));
    return results.map((r) => r.status);
  } catch (err) {
    logger.error({ err: { name: err?.name, code: err?.code, message: err?.message }, kind }, 'notify: could not send staff emails');
    return [];
  }
}

// ---------------------------------------------------------------------------------
// The two batched emails (Inquiries package)
//
// The counts are the sidebar badges' own (services/badges.js BADGE_SOURCES, MASTER_PLAN
// §3.7): entries to review (not stories, which wait for consent; approved entries with
// new photos count too), field app help still new, examples only while shown. The
// university applications submitted and not decided are counted here (the board's
// badge count went with its Applications page, final polish R34). Archived messages
// wait on nobody (D2); drafts and projects in Recently deleted are left out (D8).

// SQL: example rows count only while "show example data" is on (the database function
// srca_show_example_data() reads the setting), as everywhere else in the admin.
const SHOWN = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;
// SQL: one sidebar badge's own count, so the email and the badge can never disagree.
const badgeCount = (key) => `select ${BADGE_SOURCES[key].sql()} as n`;

/** Where the emails send staff (the Projects and Team areas' addresses). */
export const TO_REVIEW_PATH = '/admin/projects/review';
export const SLOT_MINUTES = 15;

/**
 * The 15-minute "entries to review" email (job notify.entries): once per slot, to the
 * people who get it, when entries arrived in the previous 15 minutes. Running it twice
 * for one slot sends nothing more (email_log, related entries_notice/<slot start>); a
 * slot missed by a restart sends nothing (the badge and the weekly summary still show
 * the entries). A person over the hourly staff alert cap is counted in `capped`.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{slot: string, count: number, sent: number, skipped: number, failed: number, capped: number}>}
 */
export async function sendEntriesNotice({ now = new Date() } = {}) {
  // The slot is the 15 minutes that ended at the last quarter hour on the UTC clock
  // (the job runs at :00, :15, :30, :45): run at 10:15:02, it covers 10:00 to 10:15.
  const step = SLOT_MINUTES * 60_000;
  const slotEnd = new Date(Math.floor(now.getTime() / step) * step);
  const slotStart = new Date(slotEnd.getTime() - step);
  const out = { slot: slotStart.toISOString(), count: 0, sent: 0, skipped: 0, failed: 0, capped: 0 };
  const row = await db('field_reports as fr')
    // The Projects badge's own rule (badges.js, LE C.1 #10), for entries received in the slot.
    .whereRaw(ENTRIES_WAITING_WHERE)
    .where('fr.received_at', '>=', slotStart)
    .where('fr.received_at', '<', slotEnd)
    .first(db.raw('count(*)::int as n'));
  out.count = row?.n ?? 0;
  if (!out.count) return out;
  const related = { type: 'entries_notice', id: out.slot };
  const already = await alreadySent('entries_to_review', related);
  const { publicBaseUrl } = (await import('../config.js')).default;
  for (const r of await staffRecipients('entries')) {
    if (already.has(r.to.toLowerCase())) {
      out.skipped += 1;
      continue;
    }
    const res = await sendEmail({ to: r.to, templateKey: 'entries_to_review', data: { count: out.count, link: `${publicBaseUrl}${TO_REVIEW_PATH}` }, related, unsubscribe: staffLine(r.userId) });
    if (res.status === 'failed') out.failed += 1;
    else if (res.status === 'capped') out.capped += 1;
    else out.sent += 1;
  }
  return out;
}

/**
 * The lower-cased addresses that already have this email (a 'sent' or 'logged'
 * email_log row with this related type and id). A failed, held or capped attempt is not
 * in the set, so a rerun for the same slot or Monday tries those again.
 * @returns {Promise<Set<string>>}
 */
async function alreadySent(templateKey, related) {
  const rows = await db('email_log')
    .where({ template_key: templateKey, related_type: related.type, related_id: String(related.id) })
    .whereIn('status', ['sent', 'logged'])
    .select(db.raw('lower(to_email::text) as to_email'));
  return new Set(rows.map((r) => r.to_email));
}

/**
 * What Monday's summary says, per recipient, without sending (the job and tests share
 * it). Each person sees only what their role can act on: inquiries waiting (and the late
 * ones listed, by number and kind only), field entries to review, field app help not
 * answered, university applications waiting, overdue check-ins. Someone with nothing
 * waiting gets no email. Never names a person who wrote in.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{date: string, days: number, recipients: Array<{to: string, name: string,
 *   counts: {inquiriesWaiting: number, inquiriesLate: number, entries: number, fieldHelp: number, applications: number, checkins: number},
 *   data: {name: string, summary: string, inquiry_count: number, checkin_count: number, link: string}}>}>}
 */
export async function buildWeeklySummary({ now = new Date() } = {}) {
  // Imported on first use, not at the top: crm.js imports this module, so a top-level
  // import back into crm.js would be a cycle at load time.
  const { digestParts } = await import('./email.js');
  const { DIGEST_LINES } = await import('../content/pages/emails.js');
  const { inquiryCounts, crmClock } = await import('./crm.js');
  const { publicBaseUrl } = (await import('../config.js')).default;
  const { liveTexts, fillLine, digestDay, capped, oneLine, DIGEST_TEMPLATE } = digestParts;

  const [clock, counts, words, everyone] = await Promise.all([
    crmClock(now),
    inquiryCounts({ now }),
    liveTexts(Object.values(DIGEST_LINES), DIGEST_TEMPLATE),
    staffRecipients('weekly_summary'),
  ]);
  // Only people who see the Dashboard (D4): never a Website editor.
  const recipients = everyone.filter((r) => can({ roles: r.roles }, WEEKLY_SUMMARY_CAPABILITY));
  const today = clock.today;
  const date = today;
  if (!recipients.length) return { date, days: clock.days, recipients: [] };

  const one = async (sql) => (await db.raw(sql)).rows[0]?.n ?? 0;
  // Everything is counted once for the whole team, then each recipient sees only the
  // parts their capabilities allow (below). In order:
  //   late          inquiries waiting past the reply limit (crmClock.submittedBefore is
  //                 the working-day cutoff on the staff calendar, holidays included);
  //   entries       the Projects badge (entries to review);
  //   fieldHelp     the Team badge (field app help still new); 0 if it can't be read;
  //   applications  university applications submitted and not decided;
  //   projects      overdue check-ins per live, active project, oldest first.
  const [late, entries, fieldHelp, applications, projects] = await Promise.all([
    db('inquiries as i')
      .join('inquiry_types as t', 't.id', 'i.inquiry_type_id')
      .whereRaw(INQUIRIES_WAITING_WHERE)
      .where('i.submitted_at', '<', clock.submittedBefore)
      .orderBy([{ column: 'i.submitted_at' }, { column: 'i.id' }])
      .select('i.id', 'i.submitted_at', 'i.is_example', 't.label as type_label'),
    one(badgeCount('entries')),
    one(badgeCount('help')).catch(() => 0),
    one(`select count(*)::int as n from applications a where a.status = 'submitted' and ${SHOWN('a')}`),
    db('v_checkins as c')
      .join('projects as p', 'p.id', 'c.project_id')
      .where({ 'c.state': 'overdue', 'c.is_tracked': true, 'c.project_status': 'active' })
      .whereRaw('(srca_show_example_data() or not c.project_is_example)')
      .whereRaw(liveProjectSql('p'))
      .groupBy('c.project_id', 'c.project_name', 'c.project_is_example')
      .select('c.project_id', 'c.project_name', 'c.project_is_example', db.raw('count(*)::int as overdue'), db.raw('min(c.due_date)::text as oldest_due'))
      .orderByRaw('min(c.due_date), c.project_name, c.project_id'),
  ]);
  const say = (name, vars) => fillLine(words.get(DIGEST_LINES[name]), vars);
  const checkins = projects.reduce((n, p) => n + p.overdue, 0);

  const out = [];
  for (const r of recipients) {
    const user = { roles: r.roles };
    const c = {
      inquiriesWaiting: can(user, 'crm.view') ? counts.waiting : 0,
      inquiriesLate: can(user, 'crm.view') ? late.length : 0,
      entries: can(user, 'entries.review') ? entries : 0,
      fieldHelp: can(user, 'team.manage') ? fieldHelp : 0,
      applications: can(user, 'board.view') ? applications : 0,
      checkins: can(user, 'projects.view') ? checkins : 0,
    };
    if (!c.inquiriesWaiting && !c.entries && !c.fieldHelp && !c.applications && !c.checkins) continue;
    // {summary}: blocks separated by a blank line (each becomes its own paragraph in the
    // HTML copy, as the multiline token rule in email.js renderEmail says).
    const blocks = [];
    if (c.inquiriesWaiting) {
      const lines = [say('inquiriesWaitingLine', { count: c.inquiriesWaiting })];
      if (c.inquiriesLate) {
        lines.push('');
        lines.push(clock.days === 1 ? say('inquiriesHeadingOne', { count: late.length }) : say('inquiriesHeading', { days: clock.days, count: late.length }));
        lines.push(
          ...capped(
            late.map((i) =>
              say('inquiryLine', {
                inquiry_number: i.id,
                inquiry_kind: i.is_example ? say('exampleInquiryKind', { inquiry_kind: i.type_label }) : i.type_label,
                received_on: digestDay(clock.calendar.dayOf(i.submitted_at), today),
                reply_due: digestDay(clock.calendar.responseDueDate(i.submitted_at, clock.days), today),
              }),
            ),
            words,
          ),
        );
      }
      blocks.push(lines.join('\n'));
    }
    if (c.entries) blocks.push(say('entriesLine', { count: c.entries }));
    if (c.fieldHelp) blocks.push(say('fieldHelpLine', { count: c.fieldHelp }));
    if (c.applications) blocks.push(say('applicationsLine', { count: c.applications }));
    if (c.checkins) {
      const lines = projects.map((p) => {
        const project = p.project_is_example ? say('exampleProject', { project: p.project_name }) : p.project_name;
        const day = digestDay(p.oldest_due, today);
        return p.overdue === 1 ? say('checkinLineOne', { project, date: day }) : say('checkinLine', { project, count: p.overdue, date: day });
      });
      const heading = projects.length === 1 ? say('checkinsHeadingOne', { count: checkins }) : say('checkinsHeading', { count: checkins, projects: projects.length });
      blocks.push([heading, ...capped(lines, words)].join('\n'));
    }
    const name = r.name?.trim() || oneLine(words.get(DIGEST_LINES.sharedInboxGreeting));
    out.push({
      to: r.to,
      userId: r.userId,
      name,
      counts: c,
      data: { name, summary: blocks.join('\n\n'), inquiry_count: c.inquiriesWaiting, checkin_count: c.checkins, link: `${publicBaseUrl}/admin` },
    });
  }
  return { date, days: clock.days, recipients: out };
}

/**
 * The Monday summary (job digest.send). Safe to run twice in a week: a person whose
 * summary for this Monday is already in email_log (sent or logged) is skipped; one that
 * failed is tried again by a second run the same day. A summary that was held (mail not
 * ready) or failed is sent later the same staff day by the hourly job digest.retry
 * (retryWeeklySummary below); one that was capped writes no email_log row, so it is not
 * retried: next Monday's summary (a new related id, the new staff date) lists whatever
 * is still waiting.
 * @param {{now?: Date, only?: Set<string>|null}} [opts] only: send to these lower-cased
 *   addresses alone (retryWeeklySummary); everyone else is skipped
 * @returns {Promise<{date: string, sent: number, skipped: number, failed: number, held?: number}>}
 */
export async function sendWeeklySummary({ now = new Date(), only = null } = {}) {
  const summary = await buildWeeklySummary({ now });
  const related = { type: 'weekly_summary', id: summary.date };
  const out = { date: summary.date, sent: 0, skipped: 0, failed: 0 };
  if (!summary.recipients.length) return out;
  const already = await alreadySent('overdue_digest', related);
  for (const r of summary.recipients) {
    if (already.has(r.to.toLowerCase()) || (only && !only.has(r.to.toLowerCase()))) {
      out.skipped += 1;
      continue;
    }
    // One at a time: a handful of staff, and SES's per-second limit is low.
    const res = await sendEmail({ to: r.to, templateKey: 'overdue_digest', data: r.data, related, unsubscribe: staffLine(r.userId) });
    // held (mail not ready) and capped are not counted as sent: only sent and logged
    // count in alreadySent, so a rerun on the same staff day tries them again (for held
    // and failed ones, digest.retry does; see above).
    if (res.status === 'failed') out.failed += 1;
    else if (res.status === 'held' || res.status === 'capped') out.held = (out.held ?? 0) + 1;
    else out.sent += 1;
  }
  return out;
}

/**
 * Today's Monday summary again, for the people whose summary was held (mail not ready:
 * MAIL_FROM blank, SES sandbox or paused) or failed and who have no sent or logged one
 * yet (job digest.retry, hourly at :30; DECISIONS §136, "the send resumes when mail is
 * ready"). Only for today's staff date: the related id of a summary is the staff date it
 * was due on, so a run the next day finds nothing to retry and never starts a new
 * summary. The words are built afresh, so the counts are the current ones.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{date: string, sent: number, skipped: number, failed: number, held?: number}>}
 */
export async function retryWeeklySummary({ now = new Date() } = {}) {
  const { crmClock } = await import('./crm.js');
  const { today } = await crmClock(now);
  const related = { type: 'weekly_summary', id: today };
  const done = await alreadySent('overdue_digest', related);
  const rows = await db('email_log')
    .where({ template_key: 'overdue_digest', related_type: related.type, related_id: String(related.id) })
    .whereIn('status', ['held', 'failed'])
    .distinct(db.raw('lower(to_email::text) as to_email'));
  const owed = new Set(rows.map((r) => r.to_email).filter((to) => !done.has(to)));
  if (!owed.size) return { date: today, sent: 0, skipped: 0, failed: 0 };
  return sendWeeklySummary({ now, only: owed });
}
