// Email background jobs (§12). The retention rule lives in services/email.js next to
// the table's only writer.

import { registerJob } from '../jobs.js';
import { pruneEmailLog } from '../services/email.js';

// Sunday 04:00 UTC is Saturday evening in the US and Sunday afternoon in Honiara, when
// neither office is sending mail, and clear of the 02:00/03:00 daily jobs.
registerJob('email_log.prune', { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' }, () => pruneEmailLog());
