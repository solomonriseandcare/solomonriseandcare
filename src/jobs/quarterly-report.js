// The quarterly report's background work (final polish R14), two jobs every 5 minutes
// (the shortest step src/jobs.js accepts):
//   - quarterly_report.sweep: sweep AI drafting calls stuck for 10 minutes (a restart or
//     a hung call) and put their reports back to Draft, keeping the earlier words;
//   - quarterly_report.send: continue every report still Sending whose loop is not
//     running: after a restart or deploy, a send cap, "mail not ready" (house rule 19)
//     or failures in a row. The report's own advisory lock means a loop already running
//     is left alone, and email_log means nobody gets it twice.
// resumeSending runs each loop to its end inside its job (about one email a second), so
// while a long send runs, quarterly_report.send's lock stays held and its next run waits
// until the send stops. That is harmless (one report sends at a time). The sweep is its
// own job, with its own lock, so a long send never delays it past the 10 minutes
// (STUCK_MINUTES, DECISIONS §124).

import { registerJob } from '../jobs.js';
import { resumeSending, sweepStuckDrafts } from '../services/quarterly-reports.js';

registerJob('quarterly_report.sweep', { every: 'minutes', step: 5 }, async () => ({ swept: await sweepStuckDrafts() }));

registerJob('quarterly_report.send', { every: 'minutes', step: 5 }, async () => ({ sends: await resumeSending() }));
