// Small view helpers shared by admin screens (admin-shell.md §7.5): dates in the staff
// time zone, money, numbers and week-on-week changes in plain words. Plus recentRank,
// moved here from src/admin/attention.js (removed with Needs review).

import db from '../db.js';

/** 'one photo' / '3 photos'. */
export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

const partsIn = (tz, d) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};

/**
 * @param {{tz?: string, now?: Date}} opts
 */
export function adminFormat({ tz = 'Pacific/Guadalcanal', now = new Date() } = {}) {
  const today = partsIn(tz, now);
  const yesterday = partsIn(tz, new Date(now.getTime() - 86400000));
  const short = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' });
  const long = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' });
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = new Intl.NumberFormat('en-US');
  return {
    /** 'Today 14:02' | 'Yesterday' | 'Nov 29' | 'Nov 29, 2025' */
    when(date) {
      if (!date) return '';
      const d = date instanceof Date ? date : new Date(date);
      if (Number.isNaN(d.getTime())) return '';
      const day = partsIn(tz, d);
      if (day === today) return `Today ${time.format(d)}`;
      if (day === yesterday) return 'Yesterday';
      return day.slice(0, 4) === today.slice(0, 4) ? short.format(d) : long.format(d);
    },
    /** 'YYYY-MM-DD' → 'Mon 30 Nov' */
    day(iso) {
      if (!iso) return '';
      const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? String(iso) : dayFmt.format(d).replace(',', '');
    },
    /** 'YYYY-MM-DD' → 'Nov 28' */
    date(iso) {
      if (!iso) return '';
      const s = iso instanceof Date ? iso.toISOString().slice(0, 10) : String(iso).slice(0, 10);
      const d = new Date(`${s}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? s : new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(d);
    },
    money: (n) => money.format(Number(n) || 0),
    number: (n) => num.format(Number(n) || 0),
    /** 'up 18% on the week before' | 'down 5% …' | 'the same as the week before' | null */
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
 * own record changes or one of its field entries does. (Was src/admin/attention.js;
 * same signature.)
 * @returns {Promise<Map<number, number>>} project id → its rank (0 = most recent)
 */
export async function recentRank() {
  const rows = await db('projects as p')
    .leftJoin('field_reports as fr', 'fr.project_id', 'p.id')
    .groupBy('p.id')
    .orderByRaw('greatest(p.updated_at, max(fr.updated_at)) desc, p.id desc')
    .select('p.id');
  return new Map(rows.map((r, i) => [r.id, i]));
}
