// Small view helpers shared by admin screens (admin-shell.md §7.5): dates in the staff
// time zone on one 12-hour clock, money, numbers and week-on-week changes in plain
// words. Plus recentRank (the order of projects by their latest change).
//
// Who uses what:
//   dateTimeFormat  services/activity.js, crm-model.js, data.js, reports.js and the
//                   Team, Board and Businesses routes: every "Dec 2, 2026, 8:07 PM".
//   clockFormat     services/team.js (a time of day on its own).
//   adminFormat     the Dashboard (src/routes/admin/dashboard.js), passed to its
//                   views as `fmt`.
//   recentRank      not called anywhere at the moment (see its note below).
//
// Time zones: the staff time zone is a setting (staff_time_zone, else STAFF_TZ; in
// production Pacific/Guadalcanal, UTC+11 with no daylight saving). Callers pass it in;
// this file never reads settings itself, so it stays free of database calls (except
// recentRank). Intl.DateTimeFormat does the conversion, so a timestamp stored in UTC is
// shown on the Honiara clock.

import db from '../db.js';

/**
 * The admin's one clock (FA-9, DESIGN_SPEC 4.18): 12-hour, en-US. 'Dec 2, 2026, 8:07 PM'
 * for a date and time; services and routes build theirs here rather than each its own.
 * @param {string} timeZone
 */
export const dateTimeFormat = (timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });

/** A time of day on the same clock: '8:07 PM'. */
export const clockFormat = (timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });

/** '1 photo' / '3 photos'. `many` defaults to `one` + 's'; pass it for irregular words. */
export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

// The calendar day ('YYYY-MM-DD') a moment falls on in time zone `tz`. Built from
// formatToParts so the order is fixed whatever the locale prints. Used to compare days
// ("is this today on the staff clock?"), never shown.
const partsIn = (tz, d) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};

/**
 * A set of formatters for one page, fixed to one time zone and one "now" so every date
 * on the page agrees about what "Today" is. The Dashboard builds it once per request
 * with the staff time zone (services/activity.js staffTimeZone) and the same `now` its
 * cards were counted at. Pure: no database.
 * @param {{tz?: string, now?: Date}} opts  tz defaults to production's zone
 * @returns {{when: Function, day: Function, date: Function, money: Function, number: Function, change: Function}}
 */
export function adminFormat({ tz = 'Pacific/Guadalcanal', now = new Date() } = {}) {
  const today = partsIn(tz, now);
  // 24 hours earlier is the previous calendar day in a zone without daylight saving
  // (Guadalcanal has none). In a zone that has it, an hour either side of the change
  // could name the wrong day; only the local development zone is affected.
  const yesterday = partsIn(tz, new Date(now.getTime() - 86400000));
  const short = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' });
  const long = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' });
  const time = clockFormat(tz);
  // Calendar dates ('YYYY-MM-DD', the DATE columns, which db.js keeps as strings) are
  // not moments: they are read as midnight UTC and printed in UTC, so the day never
  // shifts with the time zone.
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = new Intl.NumberFormat('en-US');
  return {
    /**
     * A moment (timestamp) relative to today on the staff clock: 'Today, 2:02 PM' |
     * 'Yesterday' | 'Nov 29' (this year) | 'Nov 29, 2025' (an earlier year). '' for a
     * missing or unreadable value, so a view never prints "Invalid Date".
     */
    when(date) {
      if (!date) return '';
      const d = date instanceof Date ? date : new Date(date);
      if (Number.isNaN(d.getTime())) return '';
      const day = partsIn(tz, d);
      if (day === today) return `Today, ${time.format(d)}`;
      if (day === yesterday) return 'Yesterday';
      return day.slice(0, 4) === today.slice(0, 4) ? short.format(d) : long.format(d);
    },
    /** 'YYYY-MM-DD' → 'Mon, Nov 30' */
    day(iso) {
      if (!iso) return '';
      const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? String(iso) : dayFmt.format(d);
    },
    /**
     * 'YYYY-MM-DD' → 'Nov 28'. Meant for calendar dates (DATE columns, which arrive as
     * strings). A JS Date is cut to its UTC day, so passing a timestamp here would show
     * the UTC date, which can be a day behind Honiara before 11 AM: use when() for those.
     */
    date(iso) {
      if (!iso) return '';
      const s = iso instanceof Date ? iso.toISOString().slice(0, 10) : String(iso).slice(0, 10);
      const d = new Date(`${s}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? s : new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(d);
    },
    /** '$1,234.50' (US dollars: the AWS bill on the Dashboard's cost card). Missing → $0.00. */
    money: (n) => money.format(Number(n) || 0),
    /** '1,234'. Missing or not a number → '0'. */
    number: (n) => num.format(Number(n) || 0),
    /**
     * 'up 18% on the week before' | 'down 5% …' | 'the same as the week before' | null.
     * Said in words, never only as a coloured arrow (WCAG 1.4.1). null when there is no
     * earlier number to compare with (0 or missing), because "up ∞%" means nothing; the
     * view then leaves the line out.
     */
    change(cur, prev, { period = 'the week before' } = {}) {
      if (!prev) return null;
      const pct = Math.round(((cur - prev) / prev) * 100);
      if (pct === 0) return `the same as ${period}`;
      return `${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% on ${period}`;
    },
  };
}

/**
 * Active projects in order of their latest change: a project counts as updated when its
 * own record changes or one of its field entries does.
 *
 * Note: no screen calls this today (All projects sorts in services/projects.js). The query
 * has no filter, so despite the word "Active" above it ranks every project, drafts,
 * Recently deleted and example projects included; a future caller must filter (for
 * example with services/project-state.js liveProjectSql) before showing the order.
 * One read of projects left-joined to field_reports; no writes.
 * @returns {Promise<Map<number, number>>} project id → its rank (0 = most recent)
 */
export async function recentRank() {
  // greatest() ignores NULLs in Postgres, so a project with no entries (max(...) is
  // NULL) still ranks by its own updated_at.
  const rows = await db('projects as p')
    .leftJoin('field_reports as fr', 'fr.project_id', 'p.id')
    .groupBy('p.id')
    .orderByRaw('greatest(p.updated_at, max(fr.updated_at)) desc, p.id desc')
    .select('p.id');
  return new Map(rows.map((r, i) => [r.id, i]));
}
