// Email background jobs (§12): the daily overdue digest, and the email_log retention
// rule, which lives in services/email.js next to the table's only writer.

import { registerJob } from '../jobs.js';
import { pruneEmailLog, sendOverdueDigest } from '../services/email.js';

// Sunday 04:00 UTC is Saturday evening in the US and Sunday afternoon in Honiara, when
// neither office is sending mail, and clear of the 02:00/03:00 daily jobs.
registerJob('email_log.prune', { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' }, () => pruneEmailLog());

// 08:00 staff time (§9.4, §12): staff see it as their day starts. Nothing has to run
// first: v_checkins works out "overdue" from the staff day (srca_today()) as it is
// read, and an inquiry's lateness from the business-day calendar at send time.
registerJob('digest.send', { every: 'day', at: '08:00', tz: 'staff' }, () => sendOverdueDigest());
