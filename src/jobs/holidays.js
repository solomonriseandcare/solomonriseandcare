// The US public holidays refresh (§12, §14): the business-day clock behind the CRM's
// overdue flag reads the `holidays` table, never the API, so this job is the only
// caller of the external holidays API.

import { registerJob } from '../jobs.js';
import { holidaysMissing, refreshHolidays } from '../services/holidays.js';

// 03:00 UTC (§12) is evening in Denver, after the US working day, so the 08:00 digest
// next morning counts with the fresh list. The holidays table starts empty on a new
// database, and the first daily run could be almost a day away, so a server that starts
// with no holidays fetches them at once; until then business days count weekends only
// (§14).
registerJob('holidays.refresh', { every: 'day', at: '03:00', tz: 'UTC' }, () => refreshHolidays(), { atBoot: () => holidaysMissing() });
