// Website page views, counted by the site itself (brief 2.10; DECISIONS "Page views
// counted by the site itself"). src/middleware/pageViews.js calls recordPageView() for a
// public page that was shown; the count waits in this process's memory and is added to
// page_view_counts (path, day, views) by one upsert every 30 seconds and on shutdown.
//
// What is kept: the page's address and the SRCA day. Nothing else: no cookie, no IP
// address, no user agent, no session, no visitor identifier. A daily tally per address
// tracks nobody, so the privacy statement's "no analytics or advertising trackers"
// stays true.
//
// Which addresses: only the public pages that exist (the fixed pages and the record
// pages /projects/:slug, /our-work/:slug, /our-businesses/:slug and the university
// board's apply pages), lower-cased, without the query string or a trailing slash. A
// bot asking for a million made-up addresses gets 404s, which are never counted, so the
// table can't grow without bound; the in-memory buffer has its own cap besides.
//
// Who calls it:
//   * src/middleware/pageViews.js (countPageViews): countablePath, isLikelyBot and
//     recordPageView, for each anonymous GET of a public page that answered 200 or 304.
//   * server.js: startPageViewFlusher() at start, then stopPageViewFlusher() and a last
//     flushPageViews() on shutdown (a deploy), so a crash loses at most 30 seconds.
//   * src/app.js mounts the middleware just before the public site's routers.
//   * src/routes/admin/spending.js (Spending & traffic): dailyViews, topPages,
//     firstCountedDay, pageViewDay and addDays for the last 30 days.
//   * src/services/dashboard.js: dashboardViews for "Website visits, last 7 days".
//   * src/services/insights.js (Data): viewsByBucket, viewsTotal, topPages,
//     bucketStarts, addDays, firstCountedDay and pageGroupOf ("where inquiries come
//     from"). Data has its own most-viewed projects query; topProjects here is used by
//     the tests.
//
// Table: page_view_counts (path text, day date, views int; primary key (path, day), and
// a CHECK on the path's characters). Reads also join projects, pillars,
// business_profiles(+versions) and open_problems to name a page.
//
// Time: a view is dated on SRCA's office calendar (Pacific/Guadalcanal, UTC+11, no
// daylight saving), not on the server's clock and not on the visitor's.
//
// Multiple instances: each instance keeps its own buffer and adds its counts with an
// upsert (views = views + excluded.views), so instances never overwrite each other.

import db from '../db.js';
import config from '../config.js';
import logger from '../logger.js';
import { dayIn } from './holidays.js';
import * as publicRoutes from '../routes/public.js';
import { dayLabel } from '../admin/charts.js';
import { liveProjectSql } from './project-state.js';

/** SRCA's office day (brief 2.11): page views are dated in Solomon Islands time. */
export const PAGE_VIEW_TIME_ZONE = 'Pacific/Guadalcanal';
export const FLUSH_EVERY_MS = 30_000;
/** Distinct (path, day) pairs held between flushes; more are dropped, not stored. */
export const MAX_BUFFERED_KEYS = 2000;
export const MAX_PATH_LENGTH = 200;

// The fixed public pages (src/routes/public.js), with a copy for the case where that
// export is ever renamed, so counting never stops the site from starting.
const FIXED_FALLBACK = ['/', '/about', '/about/impact', '/about/accountability', '/contact', '/get-involved', '/get-involved/donate', '/get-involved/universities', '/share', '/privacy', '/accessibility'];
const FIXED_PATHS = new Set(publicRoutes.FIXED_PUBLIC_PATHS ?? publicRoutes.PUBLIC_PAGE_PATHS ?? FIXED_FALLBACK);

// What page_view_counts' CHECK accepts. An address it would refuse is never buffered:
// one bad row would fail the whole save, and it would fail again at every retry.
const STORABLE_PATH = /^\/[a-z0-9/-]*$/;

// Pages addressed by a record's slug. The university board's personal portal
// (/get-involved/universities/my/:token) is never counted: its address carries a token.
const RECORD_PAGE = /^\/(?:our-work|projects|our-businesses|get-involved\/universities\/apply)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Obvious robots, link previews, monitors and scripts (the brief: "obvious bots").
// An unknown bot is counted (a slight over-count); a browser whose name happens to
// match is not (a slight under-count). The page says the figures are approximate.
const BOT_UA =
  /bot\b|bot\/|crawl|spider|slurp|archiver|facebookexternalhit|embedly|preview|whatsapp|telegram|discord|slack|linkedin|skype|headless|lighthouse|pagespeed|pingdom|uptime|statuscake|site24x7|monitor|health|python|curl|wget|httpie|go-http|java\/|okhttp|axios|node-fetch|undici|libwww|scrapy|phantom|puppeteer|playwright|selenium|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|ccbot|claudebot|anthropic|perplexity|yandex|baidu|duckduck|sogou|seznam|applebot|bingpreview|googleother|google-inspectiontool|elb-healthchecker/i;

/**
 * The address to count for a request path, or null when it is not a public page.
 * @param {string} rawPath req.path (no query string)
 * @returns {string|null}
 */
export function countablePath(rawPath) {
  // Normalise first ("/About/" → "/about"), then accept only a fixed page or a record
  // page's shape. Whether the record exists is decided later: the middleware counts the
  // view only if the page answered 200 or 304, so an unknown slug (404) is never stored.
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/') || rawPath.includes('//')) return null;
  let p = rawPath.toLowerCase();
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (!p) p = '/';
  if (p.length > MAX_PATH_LENGTH) return null;
  if (!STORABLE_PATH.test(p)) return null;
  if (FIXED_PATHS.has(p) || RECORD_PAGE.test(p)) return p;
  return null;
}

/**
 * Is this user agent an obvious robot (or missing)?
 * @param {string|undefined} ua
 */
export function isLikelyBot(ua) {
  return !ua || ua.length > 512 || BOT_UA.test(ua);
}

/** Today's SRCA day for a view at `now`. */
export function pageViewDay(now = new Date()) {
  return dayIn(PAGE_VIEW_TIME_ZONE, now);
}

// ---------------------------------------------------------------------------------
// The buffer

// The counts not yet saved, in this process only. The key joins day and path with a NUL
// character, which can never appear in either.
let buffer = new Map(); // `${day}\u0000${path}` → views
// Views refused because the buffer was full; reported in the log at the next flush.
let dropped = 0;
// The 30-second flush interval, once started.
let timer = null;

/**
 * Count one view of a public page (in memory; flushPageViews() stores it).
 * @param {string} path an address from countablePath()
 * @param {Date} [now]
 */
export function recordPageView(path, now = new Date()) {
  // Checked again here (not only in countablePath) because a value the table's CHECK
  // refuses would fail the whole batch at flush time.
  if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH || !STORABLE_PATH.test(path)) return;
  // A new (day, path) pair is refused once the buffer is full; an existing pair still
  // counts up, so a flood of made-up keys can't stop the real pages being counted.
  const key = `${pageViewDay(now)}\u0000${path}`;
  const had = buffer.get(key);
  if (had === undefined && buffer.size >= MAX_BUFFERED_KEYS) {
    dropped += 1;
    return;
  }
  buffer.set(key, (had ?? 0) + 1);
}

/**
 * Put a batch that could not be saved back into the buffer, added to whatever was
 * counted meanwhile. The same cap applies, so a long database outage loses the newest
 * pairs (counted in `dropped`) rather than growing memory.
 */
function mergeBack(counts) {
  for (const [key, n] of counts) {
    const had = buffer.get(key);
    if (had === undefined && buffer.size >= MAX_BUFFERED_KEYS) dropped += n;
    else buffer.set(key, (had ?? 0) + n);
  }
}

/**
 * Add the buffered counts to page_view_counts in one statement. Never throws: on an
 * error the counts go back into the buffer for the next try.
 * @returns {Promise<{ rows: number, views: number }>}
 */
export async function flushPageViews() {
  if (dropped) {
    logger.warn({ dropped }, 'page views not counted: too many different pages between two saves');
    dropped = 0;
  }
  if (!buffer.size) return { rows: 0, views: 0 };
  const counts = buffer;
  buffer = new Map(); // counting goes on while the write runs
  const paths = [];
  const days = [];
  const views = [];
  for (const [key, n] of counts) {
    const [day, path] = key.split('\u0000');
    days.push(day);
    paths.push(path);
    views.push(n);
  }
  try {
    // One statement for the whole batch: three parallel arrays unnested into rows, and
    // an upsert that adds to an existing (path, day) row instead of replacing it.
    await db.raw(
      `insert into page_view_counts (path, day, views)
       select * from unnest(?::text[], ?::date[], ?::int[])
       on conflict (path, day) do update set views = page_view_counts.views + excluded.views`,
      [paths, days, views],
    );
    return { rows: paths.length, views: views.reduce((a, b) => a + b, 0) };
  } catch (err) {
    // A refused value (SQLSTATE class 22 data exception or 23 constraint) would be
    // refused again at every retry and stop all counting: drop that batch. Anything else
    // (the database restarting, a lost connection) is retried with the next save.
    if (/^2[23]/.test(String(err?.code ?? ''))) {
      logger.warn({ err: { message: err?.message, code: err?.code }, rows: paths.length }, 'page views refused by the database; this batch is dropped');
      return { rows: 0, views: 0 };
    }
    logger.warn({ err: { message: err?.message, code: err?.code } }, 'page views could not be saved; will try again');
    mergeBack(counts);
    return { rows: 0, views: 0 };
  }
}

/** Save the counts every 30 seconds (not under tests, which flush themselves). */
export function startPageViewFlusher() {
  if (config.isTest || timer) return;
  timer = setInterval(() => {
    flushPageViews().catch(() => {});
  }, FLUSH_EVERY_MS);
  timer.unref?.();
}

/** Stop the 30-second flush (shutdown and tests); the caller flushes once more itself. */
export function stopPageViewFlusher() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Tests only: what is waiting in memory, and a way to empty it. */
export function pageViewsForTests({ reset = false } = {}) {
  if (!config.isTest) throw new Error('pageViewsForTests is for tests only');
  const snapshot = { size: buffer.size, dropped, entries: Object.fromEntries([...buffer].map(([k, v]) => [k.replace('\u0000', ' '), v])) };
  if (reset) {
    buffer = new Map();
    dropped = 0;
  }
  return snapshot;
}

// ---------------------------------------------------------------------------------
// Reading the counts ({from, to} are 'YYYY-MM-DD' SRCA days, both included)

// Day arithmetic on 'YYYY-MM-DD' strings, done at UTC midnight where every day is
// exactly 24 hours long. The strings are already SRCA days; UTC is only the arithmetic.
const DAY_MS = 86_400_000;
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const msOf = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** `iso` shifted by n days. */
export const addDays = (iso, n) => isoOf(msOf(iso) + n * DAY_MS);

/** Every day from `from` to `to`. */
export function daysBetween(from, to) {
  const out = [];
  for (let t = msOf(from); t <= msOf(to); t += DAY_MS) out.push(isoOf(t));
  return out;
}

/** The first day of the bucket (`week`: its Monday; `month`: the 1st) holding `iso`. */
export function bucketStart(iso, unit) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (unit === 'month') return `${iso.slice(0, 7)}-01`;
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0
  return addDays(iso, -dow);
}

/** Every bucket start from the one holding `from` to the one holding `to`. */
export function bucketStarts(from, to, unit) {
  const out = [];
  let cur = bucketStart(from, unit);
  const last = bucketStart(to, unit);
  while (cur <= last) {
    out.push(cur);
    if (unit === 'month') {
      const d = new Date(`${cur}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + 1);
      cur = isoOf(d.getTime());
    } else cur = addDays(cur, 7);
  }
  return out;
}

/**
 * Views per day, every day present (0 where nothing was counted). The gaps are filled
 * in JavaScript so the chart always has one column per day.
 */
export async function dailyViews({ from, to }) {
  const rows = await db('page_view_counts').whereBetween('day', [from, to]).groupBy('day').select(db.raw('day::text as day'), db.raw('sum(views)::int as views'));
  const byDay = new Map(rows.map((r) => [r.day, r.views]));
  return daysBetween(from, to).map((day) => ({ day, views: byDay.get(day) ?? 0 }));
}

/**
 * Views per week (from Monday) or month, every bucket present. Postgres's date_trunc
 * ('week' starts on Monday, ISO) and bucketStarts() above agree on where buckets begin,
 * which is what lets the two be matched by their start day. The unit is one of two code
 * values, passed as a bound parameter.
 */
export async function viewsByBucket({ from, to, bucket }) {
  const unit = bucket === 'week' ? 'week' : 'month';
  const rows = await db.raw(
    `select date_trunc(?, day::timestamp)::date::text as bucket, sum(views)::int as views
       from page_view_counts where day between ? and ? group by 1`,
    [unit, from, to],
  );
  const byBucket = new Map(rows.rows.map((r) => [r.bucket, r.views]));
  return bucketStarts(from, to, unit).map((b) => ({ bucket: b, views: byBucket.get(b) ?? 0 }));
}

/** All views in the period. */
export async function viewsTotal({ from, to }) {
  const row = await db('page_view_counts').whereBetween('day', [from, to]).first(db.raw('coalesce(sum(views), 0)::int as n'));
  return row?.n ?? 0;
}

/** The first day anything was counted, or null. */
export async function firstCountedDay() {
  const row = await db('page_view_counts').first(db.raw('min(day)::text as day'));
  return row?.day ?? null;
}

/**
 * The most-viewed pages, with their names (Spending & traffic). Ties go by address so
 * the list is stable. A draft or deleted project's page counted while it was live keeps
 * its views and its name here: this list is for staff only.
 */
export async function topPages({ from, to, limit = 10 }) {
  const rows = await db('page_view_counts')
    .whereBetween('day', [from, to])
    .groupBy('path')
    .select('path', db.raw('sum(views)::int as views'))
    .orderBy([{ column: 'views', order: 'desc' }, { column: 'path' }])
    .limit(limit);
  const labels = await pageLabels(rows.map((r) => r.path));
  return rows.map((r) => ({ path: r.path, label: labels.get(r.path) ?? r.path, views: r.views }));
}

/**
 * The most-viewed project pages. Matched to projects by slug; drafts, projects in
 * Recently deleted (liveProjectSql) and, while example data is off, example projects are
 * left out. A project whose slug changed keeps its older views under the old address,
 * which no longer matches, so they drop out of this list.
 */
export async function topProjects({ from, to, limit = 5 }) {
  const { rows } = await db.raw(
    `select p.id, p.name, p.slug, sum(v.views)::int as views
       from page_view_counts v join projects p on v.path = '/projects/' || p.slug
      where v.day between ? and ? and ${liveProjectSql('p')}
        and (srca_show_example_data() or not p.is_example)
      group by p.id order by views desc, p.name limit ?`,
    [from, to, limit],
  );
  return rows;
}

/**
 * The last `days` SRCA days of views, and the change on the days before (the
 * Dashboard's "Website visits, last 7 days"). Today counts as one of the days, so the
 * window is today and the six days before it; the comparison is the seven days before
 * that. changePct is null when the earlier window had no views (no division by zero).
 */
export async function lastDaysSummary({ days = 7, now = new Date() } = {}) {
  const today = pageViewDay(now);
  const from = addDays(today, -(days - 1));
  const [list, previousTotal] = await Promise.all([dailyViews({ from, to: today }), viewsTotal({ from: addDays(from, -days), to: addDays(from, -1) })]);
  const total = list.reduce((a, d) => a + d.views, 0);
  const changePct = previousTotal > 0 ? Math.round((100 * (total - previousTotal)) / previousTotal) : null;
  return { days: list.map((d) => ({ ...d, label: dayLabel(d.day) })), total, previousTotal, changePct };
}

/**
 * The Dashboard's views card, in the shape src/services/dashboard.js (admin shell) gives
 * its card: { available, total, previous, days: [{ day, label: 'Mon', views }] }.
 */
export async function dashboardViews({ days = 7, now = new Date() } = {}) {
  const s = await lastDaysSummary({ days, now });
  const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return { available: true, total: s.total, previous: s.previousTotal, days: s.days.map((d) => ({ day: d.day, label: WEEKDAY[new Date(`${d.day}T00:00:00Z`).getUTCDay()], views: d.views })) };
}

// ---------------------------------------------------------------------------------
// Page names (admin words, not public website text)

// One name for every page in routes/public.js PAGES (FIXED_PUBLIC_PATHS), as the
// Website editor's page list names it (services/website-editor.js). A page left out
// shows as its bare address in Spending & traffic's "Most-viewed pages".
const FIXED_LABELS = Object.freeze({
  '/': 'Home',
  '/about': 'About',
  '/about/impact': 'Our impact',
  '/about/accountability': 'Accountability',
  '/contact': 'Contact',
  '/get-involved': 'Get involved',
  '/get-involved/donate': 'Donate',
  '/get-involved/universities': 'University board',
  '/share': 'Share page',
  '/privacy': 'Privacy',
  '/accessibility': 'Accessibility',
});

// Addresses that were fixed pages and now redirect, so they are no longer counted, but
// their earlier days still show in "Most-viewed pages". /about/reports was the
// Reports and documents page from 2026-12-02 until it became a section of
// Accountability on 2026-12-03 (DECISIONS §152); it answers 301 there now.
const FORMER_LABELS = Object.freeze({
  '/about/reports': 'Reports and documents (now on Accountability)',
});

/**
 * Names for page addresses: the fixed pages by name, record pages by their record.
 * One query per kind of record page, only for kinds present. An address whose record is
 * gone keeps no name, and the caller shows the address itself. The business lookup
 * swallows its own error so a missing table never breaks Spending & traffic.
 * @param {string[]} paths
 * @returns {Promise<Map<string, string>>}
 */
export async function pageLabels(paths) {
  const out = new Map();
  const want = { projects: [], 'our-work': [], 'our-businesses': [], apply: [] };
  for (const p of paths) {
    if (FIXED_LABELS[p]) out.set(p, FIXED_LABELS[p]);
    else if (FORMER_LABELS[p]) out.set(p, FORMER_LABELS[p]);
    else {
      const m = /^\/(projects|our-work|our-businesses|get-involved\/universities\/apply)\/([a-z0-9-]+)$/.exec(p);
      if (m) want[m[1] === 'get-involved/universities/apply' ? 'apply' : m[1]].push(m[2]);
    }
  }
  const lookups = [];
  if (want.projects.length) {
    lookups.push(db('projects').whereIn('slug', want.projects).select('slug', 'name').then((rows) => rows.forEach((r) => out.set(`/projects/${r.slug}`, r.name))));
  }
  if (want['our-work'].length) {
    lookups.push(
      db('pillars')
        .whereIn('page_slug', want['our-work'])
        .select('page_slug', 'name')
        .then((rows) => rows.forEach((r) => out.set(`/our-work/${r.page_slug}`, `Our work: ${r.name}`))),
    );
  }
  if (want['our-businesses'].length) {
    lookups.push(
      db('business_profiles as b')
        .leftJoin('business_profile_versions as v', 'v.id', 'b.published_version_id')
        .whereIn('b.slug', want['our-businesses'])
        .select('b.slug', 'v.name')
        .then((rows) => rows.forEach((r) => out.set(`/our-businesses/${r.slug}`, r.name ? `Business: ${r.name}` : `/our-businesses/${r.slug}`)))
        .catch(() => {}),
    );
  }
  if (want.apply.length) {
    lookups.push(
      db('open_problems')
        .whereIn('slug', want.apply)
        .select('slug', 'title')
        .then((rows) => rows.forEach((r) => out.set(`/get-involved/universities/apply/${r.slug}`, `Apply: ${r.title}`))),
    );
  }
  await Promise.all(lookups);
  return out;
}

/**
 * The "where inquiries come from" group of a form's page address (Data's inquiry
 * charts). Pure: no database. The query string and fragment are dropped first; an empty
 * or missing address is "Other", not "Home".
 * @param {string|null} path inquiries.source_page
 */
export function pageGroupOf(path) {
  const p = String(path ?? '')
    .toLowerCase()
    .split(/[?#]/)[0]
    .replace(/\/+$/, '') || '/';
  if (p === '/get-involved/donate') return 'Donate';
  if (p === '/get-involved') return 'Get involved';
  if (p === '/contact') return 'Contact';
  if (p === '/get-involved/universities' || p.startsWith('/get-involved/universities/')) return 'University board';
  if (p.startsWith('/projects/')) return "A project's page";
  if (p === '/' && path) return 'Home';
  return 'Other';
}

