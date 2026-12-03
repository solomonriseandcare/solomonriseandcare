// Project update emails (final polish R12): every evening, one email per follower per
// project listing the entries approved since their last one (services/project-follow.js
// sendProjectUpdates, which holds while the "Send project updates" switch is off or mail
// is not ready, and never sends anything twice).

import { registerJob } from '../jobs.js';
import { sendProjectUpdates } from '../services/project-follow.js';

// 18:00 staff time (Pacific/Guadalcanal by default): after the working day's reviews,
// before people's evening. An entry approved at 19:00 goes in the next evening's email.
// Off until an admin turns on "Send project updates" (Settings → Organization,
// DECISIONS §136): until then each run logs that it held and moves no watermark.
registerJob('project_updates.send', { every: 'day', at: '18:00', tz: 'staff' }, () => sendProjectUpdates());
