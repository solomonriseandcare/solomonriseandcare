// Email background jobs (§12): the weekly staff summary (and its same-day retry), the
// 15-minute "entries to review" email, and the email_log retention rule, which lives in services/email.js
// next to the table's only writer.
//
// Each job is a thin call into a service, so tests run the same function directly.
// None of them throws for an email that could not be delivered: sendEmail records the
// outcome in email_log and the functions return counts that the job runner logs.

import { registerJob } from '../jobs.js';
import { pruneEmailLog } from '../services/email.js';
import { retryWeeklySummary, sendEntriesNotice, sendWeeklySummary } from '../services/notify.js';

// Sunday 04:00 UTC is Saturday evening in the US and Sunday afternoon in Honiara, when
// neither office is sending mail, and clear of the 02:00/03:00 daily jobs.
registerJob('email_log.prune', { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' }, () => pruneEmailLog());

// Monday 08:00 staff time (brief: "a weekly summary on Mondays"; it was daily before
// the 2026-12 redesign): staff see it as their week starts. Nothing has to run first:
// v_checkins works out "overdue" from the staff day (srca_today()) as it is read, and
// an inquiry's lateness from the working-day calendar at send time.
registerJob('digest.send', { every: 'week', day: 'mon', at: '08:00', tz: 'staff' }, () => sendWeeklySummary());

// Hourly at :30: a summary held on Monday (mail not ready: MAIL_FROM blank, SES sandbox
// or paused) or failed goes out once mail is ready, the same staff day only (DECISIONS
// §136). It sends only to the people whose summary for today is held or failed with no
// sent or logged one, so on any other day, or once everyone has it, it sends nothing.
registerJob('digest.retry', { every: 'hour', minute: 30 }, () => retryWeeklySummary());

// Every 15 minutes on the clock: at most one "entries to review" email per person per
// slot (brief: batched, never one email per entry). The slot is the quarter hour that
// just ended (services/notify.js sendEntriesNotice); a slot missed while no instance
// ran is not caught up (the badge and the Monday summary still show the entries).
registerJob('notify.entries', { every: 'minutes', step: 15 }, () => sendEntriesNotice());
