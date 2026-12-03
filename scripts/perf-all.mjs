#!/usr/bin/env node
// §16's budgets over every page, in one run: each page loaded `runs` times (default 3)
// with scripts/perf-3g.mjs's preset (DevTools "3G", 4x CPU slowdown, empty cache,
// 1440x900), reporting the median of each figure.
//
//   BASE=http://localhost:8080 node scripts/perf-all.mjs [runs=3]
//   BASE=https://localhost:8443 node scripts/perf-all.mjs        (through scripts/h2-front.mjs)
//   ONLY=/about,/field/ node scripts/perf-all.mjs 1              (a few pages)
//   OUT=perf.json node scripts/perf-all.mjs                      (also write every run as JSON)
//
// Pages: every fixed public page (PUBLIC_PAGE_PATHS in src/routes/public.js), the three
// Our work areas, one project, one business and one university application form (the
// first linked from the pages that list them), /login, a 404, the field app (/field/),
// and the admin's first screen (/admin) after signing in, when PERF_EMAIL,
// PERF_PASSWORD and PERF_TOTP_SECRET name a staff account on that server (a test
// account on a local database; never type real credentials into a script). Read-only:
// apart from that sign-in, every request is a GET.
//
// Budgets (§16, recorded in docs/PERFORMANCE.md):
//   * "1 MB": everything the first load transferred, at most 1,000 kB.
//   * "5 s": the main content (the page's heading and introduction) visible within 5 s.
//     It is the first contentful paint, or the largest contentful paint when that is
//     text; a decorative banner picture (aria-hidden) may arrive later and is reported
//     as LCP beside it (docs/DECISIONS.md §50).
// The field app's own budget is 250 kB (§10.12); the admin has none, so its row is
// information only.
//
// Exit status 1 when any public or field page is over budget, so it can gate a check.
// Medians, not means, because one run disturbed by the machine (a background build, a
// garbage collection) should not move the reported figure.

import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { chromium } from '@playwright/test';
import { generateSync } from 'otplib';
import { measure, VIEWPORT } from './perf-3g.mjs';
import { PUBLIC_PAGE_PATHS } from '../src/routes/public.js';

const BASE = (process.env.BASE || 'http://localhost:8080').replace(/\/$/, '');
const RUNS = Number(process.argv[2] || 3);
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;

const MB_BUDGET_KB = 1000;
const FIELD_BUDGET_KB = 250;
const VISIBLE_BUDGET_MS = 5000;
// The three pillars of §6.3 (pillars.page_slug, seeded reference rows).
const PILLAR_SLUGS = ['education', 'basic-needs', 'job-creation'];

/**
 * The first link on `path` whose address matches `pattern`, or null. Fetched through
 * the browser's request API so the local front's throwaway certificate is accepted.
 * @param {import('@playwright/test').APIRequestContext} api
 */
async function firstLink(api, path, pattern) {
  const res = await api.get(BASE + path);
  if (!res.ok()) return null;
  const html = await res.text();
  for (const m of html.matchAll(/href="([^"#?]+)"/g)) if (pattern.test(m[1])) return m[1];
  return null;
}

/**
 * Every link on `path` whose address matches `pattern`, in page order ([] if none).
 * @param {import('@playwright/test').APIRequestContext} api
 */
async function allLinks(api, path, pattern) {
  const res = await api.get(BASE + path);
  if (!res.ok()) return [];
  const html = await res.text();
  return [...new Set([...html.matchAll(/href="([^"#?]+)"/g)].map((m) => m[1]).filter((h) => pattern.test(h)))];
}

/**
 * The pages to measure, in order: fixed public pages, the pillar pages, one project,
 * business and application form found by following links (so the list follows the data
 * on that server), then sign-in, a 404, the field app and the admin. ONLY narrows it.
 * @param {import('@playwright/test').Browser} browser
 * @returns {Promise<Array<{path: string, kind: 'public'|'field'|'admin', label?: string}>>}
 */
async function pageList(browser) {
  const pages = PUBLIC_PAGE_PATHS.map((path) => ({ path, kind: 'public' }));
  for (const slug of PILLAR_SLUGS) pages.push({ path: `/our-work/${slug}`, kind: 'public' });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const project = await firstLink(ctx.request, '/our-work/education', /^\/projects\/[a-z0-9-]+$/);
  // The Our businesses list redirects to Our impact (DECISIONS §49) and, since the project
  // dashboard, business pages are linked only from the map cards a script draws, so this
  // usually finds none and skips them (a site with the demo seed has
  // /our-businesses/bakery-training-kitchen).
  let business = null;
  for (const slug of await allLinks(ctx.request, '/our-work/job-creation', /^\/projects\/[a-z0-9-]+$/)) {
    business = await firstLink(ctx.request, slug, /^\/our-businesses\/[a-z0-9-]+$/);
    if (business) break;
  }
  const apply = await firstLink(ctx.request, '/get-involved/universities', /^\/get-involved\/universities\/apply\/[a-z0-9-]+$/);
  await ctx.close();
  for (const [found, what] of [
    [project, 'a project'],
    [business, 'a business'],
    [apply, 'a university application form'],
  ]) {
    if (found) pages.push({ path: found, kind: 'public' });
    else console.warn(`perf-all: no link to ${what} found; skipped`);
  }
  pages.push({ path: '/login', kind: 'public' });
  pages.push({ path: '/this-page-does-not-exist', kind: 'public', label: '404 page' });
  pages.push({ path: '/field/', kind: 'field' });
  pages.push({ path: '/admin', kind: 'admin' });
  return ONLY ? pages.filter((p) => ONLY.has(p.path) || (p.label && ONLY.has(p.label))) : pages;
}

/**
 * A browser context signed in as the PERF_* staff account, at full speed (the sign-in
 * itself is not what is measured), or null when no account is given.
 * @param {import('@playwright/test').Browser} browser
 */
async function signedInContext(browser) {
  const { PERF_EMAIL, PERF_PASSWORD, PERF_TOTP_SECRET } = process.env;
  if (!PERF_EMAIL || !PERF_PASSWORD || !PERF_TOTP_SECRET) return null;
  const ctx = await browser.newContext({ viewport: VIEWPORT, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.locator('#login-email').fill(PERF_EMAIL);
  await page.locator('#login-password').fill(PERF_PASSWORD);
  await page.locator('form[action="/login"] button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname !== '/login', { timeout: 15_000 });
  if (new URL(page.url()).pathname === '/mfa') {
    await page.locator('#mfa-code').fill(generateSync({ secret: PERF_TOTP_SECRET }));
    await page.locator('form[action="/mfa"] button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname !== '/mfa', { timeout: 15_000 });
  }
  await page.close();
  return ctx;
}

// The lower middle value when the count is even (no averaging), so a median is always a
// value one run actually measured. Missing values (null) are left out.
const median = (values) => {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};
const mostCommon = (values) => {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};
const seconds = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(2)} s`);
const loadNow = () => os.loadavg().map((n) => n.toFixed(1)).join(' / ');

/** Median figures and budget results for one page's runs. */
function summarise(page, runs) {
  const fcp = median(runs.map((r) => r.fcp));
  const lcp = median(runs.map((r) => r.lcp));
  // "Main content visible" per run: FCP, or LCP when the largest paint is text.
  const visible = median(runs.map((r) => (r.lcpIsText && r.lcp != null ? Math.max(r.fcp, r.lcp) : r.fcp)));
  const kB = median(runs.map((r) => r.transferredKB));
  const row = {
    path: page.label ?? page.path,
    kind: page.kind,
    status: runs[0]?.status ?? null,
    fcp,
    lcp,
    lcpElement: mostCommon(runs.map((r) => r.lcpElement && `${r.lcpElement}${r.lcpIsText ? ', text' : ''}`)),
    visible,
    map: median(runs.map((r) => r.map)),
    transferredKB: kB,
  };
  if (page.kind === 'public') {
    row.mb = kB <= MB_BUDGET_KB ? 'pass' : 'FAIL';
    row.fiveS = visible != null && visible <= VISIBLE_BUDGET_MS ? 'pass' : 'FAIL';
  } else if (page.kind === 'field') {
    row.mb = kB <= FIELD_BUDGET_KB ? `pass (≤ ${FIELD_BUDGET_KB} kB)` : `FAIL (> ${FIELD_BUDGET_KB} kB)`;
    row.fiveS = 'n/a';
  } else {
    row.mb = 'info';
    row.fiveS = 'info';
  }
  return row;
}

// Main: one browser for the whole run; the signed-in context (if any) is made once and
// reused for /admin. A run that throws is reported and skipped, not fatal.
const browser = await chromium.launch();
const all = [];
const rows = [];
try {
  const pages = await pageList(browser);
  let staff = null;
  console.log(`perf-all: ${BASE}, ${pages.length} pages, ${RUNS} run(s) each, median reported`);
  // The preset slows the page's CPU 4x on top of whatever else this machine is doing,
  // so a busy machine adds to every paint time: the load is printed with the results.
  console.log(`perf-all: machine load ${loadNow()} (${os.cpus().length} cores) at the start`);
  for (const page of pages) {
    let context;
    if (page.kind === 'admin') {
      staff ??= await signedInContext(browser);
      if (!staff) {
        console.warn('perf-all: /admin skipped (set PERF_EMAIL, PERF_PASSWORD and PERF_TOTP_SECRET to a test staff account)');
        continue;
      }
      context = staff;
    }
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) {
      try {
        const { requests, ...r } = await measure(browser, BASE + page.path, { context });
        runs.push(r);
        all.push({ path: page.path, run: i + 1, ...r, requests });
      } catch (err) {
        console.warn(`perf-all: ${page.path} run ${i + 1} failed: ${err.message.split('\n')[0]}`);
      }
    }
    if (!runs.length) continue;
    const row = { ...summarise(page, runs), load: os.loadavg()[0] };
    rows.push(row);
    console.log(
      `  ${row.path.padEnd(48)} FCP ${seconds(row.fcp)}  LCP ${seconds(row.lcp)} ${row.lcpElement ?? ''}  ${row.transferredKB} kB  ${row.mb} / ${row.fiveS}  (load ${row.load.toFixed(1)})`,
    );
  }
  if (staff) await staff.close();
} finally {
  await browser.close();
}

console.log('\n| Page | FCP | LCP (element) | Main content visible | Transferred | 1 MB | 5 s |');
console.log('|---|---:|---|---:|---:|---|---|');
for (const r of rows) {
  const map = r.map != null ? `; canvas map ${seconds(r.map)}` : '';
  console.log(`| \`${r.path}\`${r.status && r.status !== 200 ? ` (${r.status})` : ''} | ${seconds(r.fcp)} | ${seconds(r.lcp)} (${r.lcpElement ?? '–'}${map}) | ${seconds(r.visible)} | ${r.transferredKB} kB | ${r.mb} | ${r.fiveS} |`);
}
console.log(`\nMachine load at the end: ${loadNow()} (1 / 5 / 15 min, ${os.cpus().length} cores).`);
const failures = rows.filter((r) => r.mb.startsWith('FAIL') || r.fiveS === 'FAIL');
console.log(failures.length ? `\n${failures.length} page(s) over budget: ${failures.map((r) => r.path).join(', ')}` : '\nEvery page within budget.');
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ base: BASE, runs: RUNS, at: new Date().toISOString(), load: os.loadavg(), rows, all }, null, 2));
// The app's modules imported for PUBLIC_PAGE_PATHS hold no connection, but exit plainly.
process.exit(failures.length ? 1 : 0);
