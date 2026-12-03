// Hosting costs (brief 2.10): one AWS Cost Explorer call a day copies the last six
// months' costs into aws_cost_cache for Spending & traffic (services/costs.js).
//
// 06:00 UTC is after AWS has added the previous day's costs, and evening in Honiara. A
// server that starts with nothing tried in the last 20 hours checks once at start-up,
// so a new environment fills in at once but a deploy (which restarts the app) doesn't
// pay for an extra call. With the switch off (COST_EXPLORER, local development and
// tests) the job does nothing. Outside service: AWS Cost Explorer (each call is billed),
// with the instance's own credentials.

import { registerJob } from '../jobs.js';
import { costsCheckDueAtStart, refreshAwsCosts } from '../services/costs.js';

registerJob('costs.fetch', { every: 'day', at: '06:00', tz: 'UTC' }, () => refreshAwsCosts({ kind: 'scheduled' }), { atBoot: () => costsCheckDueAtStart() });
