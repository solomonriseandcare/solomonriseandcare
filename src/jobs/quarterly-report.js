// The quarterly report's background work (final polish R14), every 5 minutes (the
// shortest step src/jobs.js accepts):
//   - sweep AI drafting calls stuck for 10 minutes (a restart or a hung call) and put
//     their reports back to Draft, keeping the earlier words;
//   - continue every report still Sending whose loop is not running: after a restart or
//     deploy, a send cap, "mail not ready" (house rule 19) or failures in a row. The
//     report's own advisory lock means a loop already running is left alone, and
//     email_log means nobody gets it twice.
// The sweep runs first. resumeSending then runs each loop to its end inside this job
// (about one email a second), so while a long send runs, this job's lock stays held and
// the next 5-minute run (and so the next sweep) waits until the send stops.

import { registerJob } from '../jobs.js';
import { resumeSending, sweepStuckDrafts } from '../services/quarterly-reports.js';

registerJob('quarterly_report.send', { every: 'minutes', step: 5 }, async () => {
  const swept = await sweepStuckDrafts();
  const sends = await resumeSending();
  return { swept, sends };
});
