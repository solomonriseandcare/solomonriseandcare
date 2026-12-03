// University board background job (§12 "Daily: move milestones to report_due"). The
// rule lives in services/board.js markReportsDue, which a milestone's save also calls
// for that one milestone, so a milestone added 10 days before it is due is moved (and
// the team told) at once rather than at the next run. The email it sends is
// milestone_report_due (category service: sent even after "stop all", because it is
// about the team's own application).

import { registerJob } from '../jobs.js';
import { markReportsDue } from '../services/board.js';

// 07:00 staff time: after the staff day has turned over (the 14 days count from
// srca_today()), clear of the 02:00 and 03:00 jobs, and before the 08:00 digest. With
// staff time in Honiara (UTC+11) that is 20:00 UTC the day before, so US university teams
// get the "report due" emails in their afternoon (13:00 in Utah in winter).
registerJob('milestones.report_due', { every: 'day', at: '07:00', tz: 'staff' }, () => markReportsDue());
