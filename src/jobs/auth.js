// Auth background jobs (§12). The job stays a thin call into services/users.js, where
// every write about accounts and invites lives (CONVENTIONS §4, Users). Its timing is
// not security-relevant: an expired link is refused at use, whatever this job has done.

import { registerJob } from '../jobs.js';
import { expireInvites } from '../services/users.js';

registerJob('invites.expire', { every: 'hour', minute: 0 }, () => expireInvites());
