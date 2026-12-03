// The public holidays refresh (§12, §14): the business-day clock behind the CRM's
// overdue flag reads the `holidays` table, never the API, so this job is the only
// caller of the external holidays API (Nager.Date, the course's external API).
//
// HOLIDAYS_FETCH (src/config.js) gates it: auto = production only, so tests, lane
// servers and a local `node server.js` on a fresh database never call the API (house
// rule 13; F8). Business days then count weekends only until holidays are stored.
// For the emails: the weekly summary's "no reply after N working days" list counts
// working days with this table, so a holiday is never counted against a late reply.

import config from '../config.js';
import { registerJob } from '../jobs.js';
import { holidaysMissing, refreshHolidays } from '../services/holidays.js';

/** The job's work: the refresh when HOLIDAYS_FETCH resolves on, else nothing at all. */
export async function runHolidaysRefresh() {
  if (!config.holidaysFetch.enabled) return { skipped: true, reason: `HOLIDAYS_FETCH=${config.holidaysFetch.setting}` };
  return refreshHolidays();
}

/** Whether to refresh at start-up: only when fetching is on and nothing is stored yet. */
export async function holidaysDueAtBoot() {
  return config.holidaysFetch.enabled && holidaysMissing();
}

// 03:00 UTC (§12). The holidays table starts empty on a new database, and the first
// daily run could be almost a day away, so a server that starts with no holidays
// fetches them at once (when fetching is on); until then business days count weekends
// only (§14).
registerJob('holidays.refresh', { every: 'day', at: '03:00', tz: 'UTC' }, runHolidaysRefresh, { atBoot: holidaysDueAtBoot });
