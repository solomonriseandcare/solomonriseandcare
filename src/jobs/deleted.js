// Recently deleted's purge job (final polish R18). A project deleted more than 30 days
// ago is deleted for good, one transaction per project, a batch at a time; one with
// approved field entries is "kept for the record" until an admin deletes it for good.
// The rule and its exact predicate live in services/projects.js purgeDeletedProjects.
// For the emails: a purged project's follows go with it (ON DELETE CASCADE), and its
// unsubscribe links, still valid for 400 days, then have nothing left to stop
// (services/email-suppress.js applyUnsubscribe).

import { registerJob } from '../jobs.js';
import { purgeDeletedProjects } from '../services/projects.js';

// 03:30 UTC: the free slot between holidays.refresh (03:00 UTC) and email_log.prune
// (Sunday 04:00). Idempotent: a run that stops half way leaves the rest for tomorrow.
registerJob('deleted.purge', { every: 'day', at: '03:30', tz: 'UTC' }, () => purgeDeletedProjects());
