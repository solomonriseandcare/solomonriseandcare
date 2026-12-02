// Email background jobs (§12): the weekly staff summary, the 15-minute "entries to
// review" email, and the email_log retention rule, which lives in services/email.js
// next to the table's only writer.

import { registerJob } from '../jobs.js';
import { pruneEmailLog, sendOverdueDigest } from '../services/email.js';
import { sendEntriesNotice } from '../services/notify.js';

// Sunday 04:00 UTC is Saturday evening in the US and Sunday afternoon in Honiara, when
// neither office is sending mail, and clear of the 02:00/03:00 daily jobs.
registerJob('email_log.prune', { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' }, () => pruneEmailLog());

// Monday 08:00 staff time (brief: "a weekly summary on Mondays"; it was daily before
// the 2026-12 redesign): staff see it as their week starts. Nothing has to run first:
// v_checkins works out "overdue" from the staff day (srca_today()) as it is read, and
// an inquiry's lateness from the business-day calendar at send time. The Inquiries
// package switches the body to notify.js sendWeeklySummary.
registerJob('digest.send', { every: 'week', day: 'mon', at: '08:00', tz: 'staff' }, () => sendOverdueDigest());

// Every 15 minutes on the clock: at most one "entries to review" email per person per
// slot (brief: batched, never one email per entry).
registerJob('notify.entries', { every: 'minutes', step: 15 }, () => sendEntriesNotice());
