// Auth background jobs (§12). The job stays a thin call into services/users.js, where
// every write about accounts and invites lives (CONVENTIONS §4, Users). Its timing is
// not security-relevant: an expired link is refused at use, whatever this job has done.
// What it adds is the record: one user.invite_expire row in Activity (audit_log) per
// invite that ran out unused, so an admin can see who never signed up. Hourly at :00.

import { registerJob } from '../jobs.js';
import { expireInvites } from '../services/users.js';

registerJob('invites.expire', { every: 'hour', minute: 0 }, () => expireInvites());
