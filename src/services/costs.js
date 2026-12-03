// Hosting costs for Spending & traffic (brief 2.10; DECISIONS "Hosting costs from AWS
// Cost Explorer"). Once a day the costs.fetch job (src/jobs/costs.js) asks AWS Cost
// Explorer for the last six months' costs grouped by AWS service (ce:GetCostAndUsage,
// US$0.01 a call) and copies them into aws_cost_cache. Pages only read that copy: no
// page ever calls AWS, so opening Spending & traffic costs nothing and never waits.
//
// Every attempt is written to aws_cost_fetches with what happened. Until one has
// worked, the page says "Not connected yet", whatever the reason: the instance role
// doesn't have the permission yet (AccessDenied), the server has no AWS credentials
// (local development), Cost Explorer isn't turned on for the account, or the switch
// is off on this server (COST_EXPLORER, on only in production by default, so local
// development and tests never call AWS).
//
// The month-end estimate is linear (spent so far ÷ days covered × days in the month):
// SRCA's costs are almost all hourly (servers, database, load balancer), so it is close
// and easy to explain, and it needs no second API call.
//
// Who calls it:
//   * src/jobs/costs.js: the daily costs.fetch job (06:00 UTC) and the start-up check
//     (costsCheckDueAtStart) call refreshAwsCosts().
//   * src/routes/admin/spending.js: GET /admin/spending reads costPage(); POST
//     /admin/spending/check ("Check now", admins only) asks checkNow() and then
//     refreshAwsCosts({ kind: 'manual' }).
//   * src/services/dashboard.js: the Dashboard's cost card reads dashboardCost().
//   * src/services/exports.js: the Hosting costs CSV reads the same copy.
//
// Tables:
//   * aws_cost_cache (month, service, amount, currency, is_estimated, fetched_at): one
//     row per AWS service per month, replaced in full for the six months on every
//     successful fetch.
//   * aws_cost_fetches (kind 'scheduled'|'manual', outcome 'ok'|'not_connected'|'failed',
//     detail, attempted_at): one row per attempt, the history behind "Not connected
//     yet", "Updated …" and the hourly Check now gate.
//
// Time: AWS bills by the UTC calendar month, so every month boundary here is UTC
// (firstOfMonthUtc), not the staff time zone. That keeps the page's figures equal to the
// AWS console's.
//
// Privacy and safety: AWS's own error messages name the account and the role, so they
// are never shown or stored; classifyCostError turns them into plain sentences.

import db from '../db.js';
import config from '../config.js';
import logger from '../logger.js';

/** The budget alert the page shows (brief 2.10: $70/month). */
export const HOSTING_BUDGET_USD = 70;
/** How many months the chart and the cache cover, the current one included. */
export const COST_MONTHS = 6;
/** Check now may ask AWS at most once an hour (every call costs US$0.01). */
export const CHECK_NOW_COOLDOWN_MS = 60 * 60 * 1000;
/** A copy older than this is "more than a day old" and Check now is offered again. */
export const STALE_AFTER_MS = 20 * 60 * 60 * 1000;
/** Most answer pages read in one fetch: a safety stop if AWS kept paging. */
export const MAX_PAGES = 5;

/** Plain category names, in the order the page lists them (brief 2.10). */
export const COST_CATEGORIES = Object.freeze([
  { key: 'web_servers', label: 'Web servers', help: 'The computers that run the website (Elastic Beanstalk and EC2), their disks and addresses' },
  { key: 'database', label: 'Database', help: 'The database server (Amazon RDS)' },
  { key: 'load_balancer', label: 'Load balancer', help: 'Shares visitors between the web servers' },
  { key: 'file_storage', label: 'File storage', help: 'Deploy files and logs in S3 (photos are kept in the database)' },
  { key: 'email', label: 'Email', help: 'Emails the website sends (Amazon SES)' },
  { key: 'monitoring', label: 'Monitoring', help: 'CloudWatch logs and alarms' },
  { key: 'other', label: 'Other', help: 'Everything else, such as stored passwords (Secrets Manager), this cost check and tax' },
]);

// AWS service names as Cost Explorer spells them, mapped to the page's plain categories.
// EXACT is tried first; FALLBACK catches renamed or new spellings by keyword; anything
// else is "Other".
const EXACT = new Map([
  ['Amazon Elastic Compute Cloud - Compute', 'web_servers'],
  ['EC2 - Other', 'web_servers'],
  ['AWS Elastic Beanstalk', 'web_servers'],
  ['Amazon Virtual Private Cloud', 'web_servers'],
  ['Amazon Relational Database Service', 'database'],
  ['Amazon Elastic Load Balancing', 'load_balancer'],
  ['Elastic Load Balancing', 'load_balancer'],
  ['Amazon Simple Storage Service', 'file_storage'],
  ['Amazon Simple Email Service', 'email'],
  ['AmazonCloudWatch', 'monitoring'],
  ['Amazon CloudWatch', 'monitoring'],
  ['CloudWatch Events', 'monitoring'],
  ['AWS CloudTrail', 'monitoring'],
  ['AWS X-Ray', 'monitoring'],
]);

const FALLBACK = [
  [/Elastic Compute Cloud|\bEC2\b|Beanstalk/i, 'web_servers'],
  [/Relational Database|\bRDS\b/i, 'database'],
  [/Load Balanc/i, 'load_balancer'],
  [/Simple Storage|\bS3\b/i, 'file_storage'],
  [/Simple Email|\bSES\b/i, 'email'],
  [/CloudWatch|CloudTrail/i, 'monitoring'],
];

/**
 * The plain category of an AWS service name as Cost Explorer reports it.
 * @param {string} service
 * @returns {string} a COST_CATEGORIES key
 */
export function categoryFor(service) {
  const s = String(service ?? '');
  if (EXACT.has(s)) return EXACT.get(s);
  for (const [re, key] of FALLBACK) if (re.test(s)) return key;
  return 'other';
}

// ---------------------------------------------------------------------------------
// The switch and the test seam

let seam = null; // { enabled?: boolean, getCostAndUsage?: (input) => Promise<object> }

/** Tests only: force the switch and replace the AWS call. No argument resets it. */
export function setCostExplorerForTests(opts) {
  if (!config.isTest) throw new Error('setCostExplorerForTests is for tests only');
  seam = opts ?? null;
}

/** Is this server allowed to call Cost Explorer? (COST_EXPLORER: auto = production only) */
export function costsEnabled() {
  if (seam && typeof seam.enabled === 'boolean') return seam.enabled;
  if (config.isTest) return false;
  if (config.costExplorer && typeof config.costExplorer.enabled === 'boolean') return config.costExplorer.enabled;
  return config.isProd;
}

// One Cost Explorer client per process, made on the first real call.
let client = null;

/**
 * One ce:GetCostAndUsage call (one page of the answer). Goes to the test seam when a
 * test set one; refuses outright under tests otherwise (so a test can never spend money
 * or need credentials). Throws whatever the AWS SDK throws; fetchAwsCosts classifies it.
 */
async function getCostAndUsage(input) {
  if (seam?.getCostAndUsage) return seam.getCostAndUsage(input);
  if (config.isTest) throw Object.assign(new Error('Tests never call AWS'), { name: 'CredentialsProviderError' });
  // Loaded only when a check runs, so starting the app never loads the AWS library.
  const { CostExplorerClient, GetCostAndUsageCommand } = await import('@aws-sdk/client-cost-explorer');
  // Cost Explorer's API lives in us-east-1 whatever region the app runs in. The default
  // credential chain finds the instance role in production, as email.js does for SES.
  client ??= new CostExplorerClient({ region: 'us-east-1', maxAttempts: 2, requestHandler: { requestTimeout: 10_000 } });
  return client.send(new GetCostAndUsageCommand(input));
}

// ---------------------------------------------------------------------------------
// Pure helpers

// Dates are 'YYYY-MM-DD' strings read on the UTC calendar (AWS's billing calendar).
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** The 1st of the month `offset` months from `now`'s UTC month. */
export function firstOfMonthUtc(now, offset = 0) {
  return isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)));
}

const todayUtc = (now) => isoDay(now);
const daysInMonth = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTH_NAMES.map((m) => m.slice(0, 3));
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The one Cost Explorer request: six months, monthly, by service, without credits and
 * refunds. End is today (UTC) and exclusive, so the current month runs to the end of
 * yesterday. On the 1st of a month the current month is not in the answer yet, and the
 * page shows $0 for it until the next day's check. UnblendedCost is what the bill says
 * before credits; credits and refunds are left out so a promotional credit doesn't make
 * the month look free.
 */
export function costQueryInput(now = new Date()) {
  return {
    TimePeriod: { Start: firstOfMonthUtc(now, -(COST_MONTHS - 1)), End: todayUtc(now) }, // End is exclusive
    Granularity: 'MONTHLY',
    Metrics: ['UnblendedCost'],
    GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
    Filter: { Not: { Dimensions: { Key: 'RECORD_TYPE', Values: ['Credit', 'Refund'] } } },
  };
}

/**
 * Rows from Cost Explorer's answer pages (zero amounts left out). Read defensively: a
 * period without a proper start date is skipped, service names are capped at 200
 * characters, amounts are rounded to 4 decimals (the cache column's precision), and a
 * currency that is not three letters falls back to USD. `isEstimated` is AWS's own flag
 * for a month that is not closed yet.
 * @returns {Array<{ month: string, service: string, amount: number, currency: string, isEstimated: boolean }>}
 */
export function parseCostResponse(pages) {
  const rows = [];
  for (const page of pages ?? []) {
    for (const period of page?.ResultsByTime ?? []) {
      const month = `${String(period?.TimePeriod?.Start ?? '').slice(0, 7)}-01`;
      if (!/^\d{4}-\d{2}-01$/.test(month)) continue;
      for (const g of period.Groups ?? []) {
        const service = String(g?.Keys?.[0] ?? '').slice(0, 200) || 'Unknown';
        const amount = Math.round(Number(g?.Metrics?.UnblendedCost?.Amount ?? 0) * 10000) / 10000;
        if (!Number.isFinite(amount) || amount === 0) continue;
        const unit = String(g?.Metrics?.UnblendedCost?.Unit ?? 'USD').toUpperCase();
        rows.push({ month, service, amount, currency: /^[A-Z]{3}$/.test(unit) ? unit : 'USD', isEstimated: Boolean(period.Estimated) });
      }
    }
  }
  // One row per (month, service): a service repeated across pages is added up.
  const merged = new Map();
  for (const r of rows) {
    const key = `${r.month}|${r.service}`;
    const had = merged.get(key);
    if (had) had.amount = Math.round((had.amount + r.amount) * 10000) / 10000;
    else merged.set(key, { ...r });
  }
  return [...merged.values()];
}

// AWS error names that mean "this server may not read costs": the instance role lacks
// ce:GetCostAndUsage, or the credentials are wrong or expired.
const NOT_ALLOWED = new Set(['AccessDeniedException', 'AccessDenied', 'UnrecognizedClientException', 'InvalidClientTokenId', 'ExpiredTokenException', 'UnauthorizedException']);

/**
 * What a failed call means, in plain words. Never AWS's own message: it names the
 * account and the role.
 * @returns {{ outcome: 'not_connected'|'failed', detail: string }}
 */
export function classifyCostError(err) {
  const name = String(err?.name ?? err?.code ?? 'Error').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) || 'Error';
  const status = err?.$metadata?.httpStatusCode;
  if (NOT_ALLOWED.has(name) || status === 403) return { outcome: 'not_connected', detail: `AWS says the website isn't allowed to read costs yet. (${name})` };
  if (name === 'CredentialsProviderError' || /credential/i.test(name)) return { outcome: 'not_connected', detail: `This server has no AWS credentials. (${name})` };
  if (name === 'DataUnavailableException') return { outcome: 'not_connected', detail: `Cost Explorer has no data yet. It can take a day after it is turned on. (${name})` };
  if (name === 'ERR_MODULE_NOT_FOUND' || err?.code === 'ERR_MODULE_NOT_FOUND') return { outcome: 'not_connected', detail: 'The AWS Cost Explorer library is not installed on this server.' };
  return { outcome: 'failed', detail: `AWS didn't answer this time. The next daily check will try again. (${name})` };
}

/**
 * Spent so far ÷ days covered × days in the month (null before a whole day is known).
 * Example: $21.00 over the first 10 days of a 30-day month → $63.00.
 */
export function linearEstimate({ monthToDate, daysCovered, daysInMonth: dim }) {
  if (!daysCovered || daysCovered < 1) return null;
  return round2((Number(monthToDate) / daysCovered) * dim);
}

// ---------------------------------------------------------------------------------
// Fetching

/**
 * Ask AWS for the costs and replace the cached months. Never throws: the outcome is
 * written to aws_cost_fetches and returned ('off' writes nothing and calls nothing).
 * Callers: the costs.fetch job and the Check now route (which checks checkNow() first
 * and writes the data.cost_refresh audit row itself).
 * @param {{ kind?: 'scheduled'|'manual', now?: Date }} [opts]
 * @returns {Promise<{ outcome: 'ok'|'not_connected'|'failed'|'off', rows?: number, detail?: string }>}
 */
// The fetch running in this process, if any. While it runs, later callers get the same
// promise (and so the first caller's `kind`).
let inFlight = null;

export function refreshAwsCosts(opts = {}) {
  // Two admins pressing Check now together (or Check now during the daily run) share one
  // call: each call is billed. Across servers the hourly gate and the job lock do this.
  inFlight ??= fetchAwsCosts(opts).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * The fetch itself: page through Cost Explorer's answer, then swap the cached months in
 * one transaction (delete from the window's first month on, insert the new rows, record
 * the 'ok' attempt). A page never sees half a copy: readers see the old months or the
 * new ones. Any failure, from AWS or from the database, is classified, logged without
 * AWS's message and recorded as a failed or not-connected attempt; the old copy stays.
 */
async function fetchAwsCosts({ kind = 'scheduled', now = new Date() } = {}) {
  if (!costsEnabled()) return { outcome: 'off' };
  const input = costQueryInput(now);
  try {
    const pages = [];
    let token;
    // NextPageToken appears only when the answer is long (many services); MAX_PAGES
    // stops a misbehaving answer from looping (and billing) for ever.
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const page = await getCostAndUsage(token ? { ...input, NextPageToken: token } : input);
      pages.push(page);
      token = page?.NextPageToken;
      if (!token) break;
    }
    const rows = parseCostResponse(pages);
    await db.transaction(async (trx) => {
      await trx('aws_cost_cache').where('month', '>=', input.TimePeriod.Start).del();
      if (rows.length) {
        await trx('aws_cost_cache').insert(
          rows.map((r) => ({ month: r.month, service: r.service, amount: r.amount, currency: r.currency, is_estimated: r.isEstimated, fetched_at: now })),
        );
      }
      await trx('aws_cost_fetches').insert({ kind, outcome: 'ok', detail: null, attempted_at: now });
    });
    logger.info({ rows: rows.length, kind }, 'hosting costs copied from AWS');
    return { outcome: 'ok', rows: rows.length };
  } catch (err) {
    const { outcome, detail } = classifyCostError(err);
    const log = { kind, name: err?.name, httpStatus: err?.$metadata?.httpStatusCode };
    if (outcome === 'failed') logger.warn(log, 'hosting costs could not be read from AWS');
    else logger.info(log, 'hosting costs: not connected to AWS Cost Explorer');
    // Recording the attempt is best effort: if the database is the problem, the log line
    // above is all that remains, and the function still answers instead of throwing.
    await db('aws_cost_fetches')
      .insert({ kind, outcome, detail: detail.slice(0, 300), attempted_at: now })
      .catch((e) => logger.warn({ err: { message: e?.message } }, 'could not record the cost check'));
    return { outcome, detail };
  }
}

/**
 * The last attempt and the last one that worked (two small reads of aws_cost_fetches,
 * newest first; the id breaks a tie between attempts in the same instant).
 */
export async function latestAttempts() {
  const [last, ok] = await Promise.all([
    db('aws_cost_fetches').orderBy([{ column: 'attempted_at', order: 'desc' }, { column: 'id', order: 'desc' }]).first('attempted_at', 'kind', 'outcome', 'detail'),
    db('aws_cost_fetches').where('outcome', 'ok').orderBy([{ column: 'attempted_at', order: 'desc' }, { column: 'id', order: 'desc' }]).first('attempted_at'),
  ]);
  return {
    lastAttempt: last ? { at: last.attempted_at, kind: last.kind, outcome: last.outcome, detail: last.detail } : null,
    lastOk: ok ? { at: ok.attempted_at } : null,
  };
}

/**
 * May an admin's Check now call AWS? Only when the switch is on, the last attempt is
 * more than an hour old, and costs aren't fresh (none copied yet, or over 20 hours old).
 * The gate is what keeps the button from costing money: the daily job already keeps a
 * working connection fresh, so Check now is really for "we just fixed the permission".
 * It is read and then acted on without a lock, so two instances could both pass in the
 * same moment; the worst case is one extra US$0.01 call.
 * `attempts` lets costPage pass the rows it already read.
 * @returns {Promise<{ allowed: boolean, reason: string|null }>}
 */
export async function checkNow({ now = new Date(), attempts } = {}) {
  if (!costsEnabled()) return { allowed: false, reason: 'Cost Explorer is switched off on this server.' };
  const { lastAttempt, lastOk } = attempts ?? (await latestAttempts());
  if (lastAttempt && now - new Date(lastAttempt.at) < CHECK_NOW_COOLDOWN_MS) {
    return { allowed: false, reason: 'Costs were checked less than an hour ago. Try again later.' };
  }
  if (lastOk && now - new Date(lastOk.at) < STALE_AFTER_MS) {
    return { allowed: false, reason: 'Costs were copied from AWS in the last 20 hours. The daily check keeps them up to date.' };
  }
  return { allowed: true, reason: null };
}

/** The job's start-up rule: check at boot only if nothing was tried in 20 hours (deploys restart the app). */
export async function costsCheckDueAtStart({ now = new Date() } = {}) {
  if (!costsEnabled()) return false;
  const last = await db('aws_cost_fetches').max({ at: 'attempted_at' }).first();
  return !last?.at || now - new Date(last.at) >= STALE_AFTER_MS;
}

// ---------------------------------------------------------------------------------
// Reading the copy

/**
 * Everything Spending & traffic shows about costs. Reads the database only.
 *
 * state: 'connected' once any fetch has ever worked (even if later ones failed: the page
 * then shows the old figures with a warning), 'not_connected' while the switch is on but
 * nothing has worked yet, 'off' when this server may not call AWS at all.
 *
 * months: the six UTC months oldest first, each with a short and a long label, the
 * amount (0 for a month with no rows) and AWS's "estimated" flag.
 *
 * current: this UTC month, its cost by plain category (each with its AWS services,
 * largest first), the month so far, the days covered and the linear estimate.
 * @param {{ now?: Date }} [opts]
 */
export async function costPage({ now = new Date() } = {}) {
  const enabled = costsEnabled();
  const attempts = await latestAttempts();
  const { lastAttempt, lastOk } = attempts;
  // A server with an old copy but the switch now off still shows the copy (connected).
  const state = lastOk ? 'connected' : enabled ? 'not_connected' : 'off';
  const month = firstOfMonthUtc(now);
  const start = firstOfMonthUtc(now, -(COST_MONTHS - 1));

  // Two reads of the copy: the monthly totals for the chart (month::text keeps the date
  // as 'YYYY-MM-DD' rather than a Date shifted by the server's zone), and this month's
  // rows by service for the categories.
  const [byMonth, current] = await Promise.all([
    db('aws_cost_cache').where('month', '>=', start).groupBy('month').select(db.raw('month::text as month'), db.raw('sum(amount)::float8 as amount'), db.raw('bool_or(is_estimated) as est')),
    db('aws_cost_cache').where('month', month).select('service', db.raw('amount::float8 as amount'), 'currency'),
  ]);

  const monthMap = new Map(byMonth.map((r) => [r.month, r]));
  const months = [];
  for (let i = COST_MONTHS - 1; i >= 0; i -= 1) {
    const m = firstOfMonthUtc(now, -i);
    const row = monthMap.get(m);
    const isCurrent = m === month;
    months.push({ month: m, label: SHORT[Number(m.slice(5, 7)) - 1], longLabel: `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}${isCurrent ? ' (so far)' : ''}`, amount: round2(row?.amount ?? 0), isEstimated: Boolean(row?.est), isCurrent });
  }

  // Each category's AWS services and what each cost this month (final polish R33,
  // "by service"): largest first, from the same copy (no AWS call).
  const cats = new Map(COST_CATEGORIES.map((c) => [c.key, { ...c, amount: 0, services: [] }]));
  for (const r of current) {
    const c = cats.get(categoryFor(r.service));
    c.amount += Number(r.amount);
    c.services.push({ service: r.service, amount: round2(Number(r.amount)), currency: r.currency ?? 'USD' });
  }
  for (const c of cats.values()) {
    c.amount = round2(c.amount);
    c.services.sort((a, b) => b.amount - a.amount || a.service.localeCompare(b.service));
  }
  const monthToDate = round2([...cats.values()].reduce((a, c) => a + c.amount, 0));

  // Cost Explorer's figures run to the end of the day before the copy (UTC).
  // Example: a copy made on 10 March at 06:00 UTC covers 1–9 March, so the estimate
  // divides by 9. A copy from last month (or from the 1st of this month) covers none of
  // this month, so there is no estimate yet.
  let coveredTo = null;
  if (lastOk) {
    const okDay = isoDay(new Date(lastOk.at));
    const before = isoDay(new Date(Date.parse(`${okDay}T00:00:00Z`) - 86_400_000));
    if (before.slice(0, 7) === month.slice(0, 7)) coveredTo = before;
  }
  const daysCovered = coveredTo ? Number(coveredTo.slice(8, 10)) : 0;
  const estimate = state === 'connected' ? linearEstimate({ monthToDate, daysCovered, daysInMonth: daysInMonth(month) }) : null;
  const gate = await checkNow({ now, attempts });
  // Two warnings the page can show under the figures: the copy is over 20 hours old, or
  // the newest attempt failed after the copy was made (the figures are from before).
  const stale = Boolean(lastOk && now - new Date(lastOk.at) >= STALE_AFTER_MS);
  const lastFailedAfterOk = Boolean(lastOk && lastAttempt && lastAttempt.outcome !== 'ok' && new Date(lastAttempt.at) > new Date(lastOk.at));

  return {
    state,
    enabled,
    lastAttempt,
    lastOk,
    stale,
    lastFailedAfterOk,
    budget: HOSTING_BUDGET_USD,
    currency: 'USD',
    current: {
      month,
      label: `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`,
      coveredFrom: month,
      coveredTo,
      coveredLabel: coveredTo ? `${SHORT[Number(month.slice(5, 7)) - 1]} 1${daysCovered > 1 ? `–${daysCovered}` : ''}` : null,
      monthToDate,
      estimate,
      overBudget: estimate !== null && estimate > HOSTING_BUDGET_USD,
      categories: [...cats.values()],
    },
    months,
    canCheckNow: gate.allowed,
    checkNowReason: gate.reason,
  };
}

/**
 * The short form of costPage for other screens: the month so far, the estimate, the
 * budget and when the copy was made. Figures are null unless connected.
 */
export async function costSummary({ now = new Date() } = {}) {
  const p = await costPage({ now });
  const connected = p.state === 'connected';
  return {
    state: p.state,
    monthToDate: connected ? p.current.monthToDate : null,
    estimate: connected ? p.current.estimate : null,
    budget: p.budget,
    overBudget: p.current.overBudget,
    coveredLabel: connected ? p.current.coveredLabel : null,
    fetchedAt: p.lastOk?.at ?? null,
  };
}

/**
 * The Dashboard's cost card, in the shape src/services/dashboard.js (admin shell) gives
 * its card: { connected, monthToDate, estimate, budget, currency, monthStart
 * 'YYYY-MM-01', asOf }. The same figures as Spending & traffic: AWS's month is the UTC
 * month, and the estimate divides by the days AWS has reported (up to yesterday, UTC),
 * not by today's date, so the two screens never disagree. estimate is null when
 * Spending & traffic shows none either.
 */
export async function dashboardCost({ now = new Date() } = {}) {
  const s = await costSummary({ now });
  const connected = s.state === 'connected';
  return {
    connected,
    monthToDate: s.monthToDate,
    // Null before AWS has reported a whole day of this month (about the first 30 hours
    // of each UTC month): there is no linear estimate yet, and the card then leaves out
    // its "on track for" words, as Spending & traffic does.
    estimate: connected ? s.estimate : null,
    budget: s.budget,
    currency: 'USD',
    monthStart: firstOfMonthUtc(now),
    asOf: s.fetchedAt,
  };
}
