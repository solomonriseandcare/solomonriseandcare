// AWS costs for Spending & traffic (job costs.fetch): one Cost Explorer reading a day,
// 06:00 UTC, which is after AWS has settled the previous day's figures. Base stub: the
// Data & spending package fills in the body and adds { atBoot } (fetch at start-up when
// the cache is stale). Nothing is called while COST_EXPLORER is off (config.costExplorer).

import { registerJob } from '../jobs.js';

registerJob('costs.fetch', { every: 'day', at: '06:00', tz: 'UTC' }, async () => {});
