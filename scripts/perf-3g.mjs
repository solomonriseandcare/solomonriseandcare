// The §16 load-time check, repeatable: Chrome DevTools' "3G" preset (2,000 ms latency,
// about 400 kbps each way) with a 4x CPU slowdown, an empty cache and a 1440x900 window.
//
//   node scripts/perf-3g.mjs [path=/] [runs=3]        BASE=http://localhost:8080 by default
//   VERBOSE=1 node scripts/perf-3g.mjs /              also prints every request (a waterfall)
//
// Prints per run: first contentful paint, largest contentful paint and its element
// (and whether it is text or a picture), DOMContentLoaded, load, `map` (when the Home
// tour's canvas first has pixels: the canvas renderer, §7.12 rule 3) and the bytes
// transferred, in kB of 1,000 bytes as DevTools counts them (headers included). The
// paint times are read 1.5 s after `load`; the byte count goes on until the network has
// been quiet for a second (at most 20 s more), so fonts and pictures still arriving
// after `load` are counted too, and stops if the page moves on (the field app sends a
// signed-out visitor to /login).
// scripts/perf-all.mjs runs this over every page; results are recorded in
// docs/PERFORMANCE.md.
//
// Against a TLS server (the deployed site, or the local HTTP/2 front in
// scripts/h2-front.mjs) set BASE to its https:// address; certificate errors are
// ignored so the front's throwaway certificate works.
//
// How it measures: Chrome DevTools Protocol (CDP) for the throttling and the network
// log, the browser's own Performance API for the paint times. A local tool for the
// team; the app never runs it, and it only sends GET requests.
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

/**
 * DevTools' "3G" preset (formerly "Slow 3G") and its 4x CPU slowdown (§16). Throughput
 * is in bytes per second: 50,000 B/s is 400 kbit/s.
 */
export const PRESET = Object.freeze({ latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000, cpuSlowdown: 4 });
export const VIEWPORT = Object.freeze({ width: 1440, height: 900 });

/**
 * Throttle a page with the §16 preset and an empty, disabled cache.
 * @param {import('@playwright/test').BrowserContext} ctx
 * @param {import('@playwright/test').Page} page
 */
async function throttle(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: PRESET.latency,
    downloadThroughput: PRESET.downloadThroughput,
    uploadThroughput: PRESET.uploadThroughput,
    connectionType: 'cellular3g',
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: PRESET.cpuSlowdown });
  return cdp;
}

/**
 * Load one page once under the preset and report its timings.
 * @param {import('@playwright/test').Browser} browser
 * @param {string} url absolute URL
 * @param {{context?: import('@playwright/test').BrowserContext}} [opts] a context to
 *   load the page in (e.g. one already signed in); a fresh one otherwise
 * @returns {Promise<{fcp: number, lcp: number|null, lcpElement: string|null, lcpIsText: boolean|null,
 *   domContentLoaded: number, load: number, map: number|null, transferredKB: number, status: number|null,
 *   requests: Array<{url: string, kB: number|null, startMs: number, endMs: number|null}>}>}
 */
export async function measure(browser, url, { context } = {}) {
  const origin = new URL(url).origin;
  const ctx = context ?? (await browser.newContext({ viewport: VIEWPORT, ignoreHTTPSErrors: true }));
  const page = await ctx.newPage();
  try {
    const cdp = await throttle(ctx, page);
    // The network log: every request by id with its start and end (CDP timestamps, in
    // seconds), what is still in flight, and when anything last happened, for the
    // "quiet for a second" wait at the end.
    const reqs = new Map();
    const inFlight = new Set();
    let lastActivity = Date.now();
    let leftAt = null; // set when the page asks for another document (moves on)
    let documents = 0;
    cdp.on('Network.requestWillBeSent', (e) => {
      if (e.type === 'Document' && !e.redirectResponse && (documents += 1) > 1 && leftAt === null) leftAt = Date.now();
      if (leftAt !== null) return;
      if (!reqs.has(e.requestId)) reqs.set(e.requestId, { url: e.request.url.replace(origin, ''), start: e.timestamp });
      inFlight.add(e.requestId);
      lastActivity = Date.now();
    });
    // encodedDataLength is the bytes on the wire (compressed, headers included), which
    // is what DevTools' "transferred" column shows and what the 1 MB budget counts.
    cdp.on('Network.loadingFinished', (e) => {
      const r = reqs.get(e.requestId);
      if (r) Object.assign(r, { bytes: e.encodedDataLength, end: e.timestamp });
      inFlight.delete(e.requestId);
      lastActivity = Date.now();
    });
    cdp.on('Network.loadingFailed', (e) => {
      inFlight.delete(e.requestId);
      lastActivity = Date.now();
    });
    // The canvas renderer draws the coastline first, so a non-transparent pixel in the
    // middle of the first 2D canvas means "the map is visible". MapLibre (WebGL) never
    // loads on this preset (§7.12 rule 3), so a 2D context is always the right one.
    await page.addInitScript(() => {
      const t = setInterval(() => {
        const c = document.querySelector('#stage canvas, canvas');
        if (!c || !c.width) return;
        try {
          const d = c.getContext('2d')?.getImageData((c.width / 2) | 0, (c.height / 2) | 0, 1, 1).data;
          if (d && d[3] > 0) {
            window.__mapAt = performance.now();
            clearInterval(t);
          }
        } catch {
          clearInterval(t);
        }
      }, 50);
    });

    const response = await page.goto(url, { waitUntil: 'load', timeout: 120_000 });
    await page.waitForTimeout(1500);
    if (leftAt !== null) throw new Error(`${url} moved to another page within 1.5 s of load; its paint times are lost`);
    // Read inside the page: LCP through a buffered PerformanceObserver (the last entry is
    // the final largest paint), FCP and the navigation timings from performance entries.
    // All times are milliseconds from the start of navigation.
    const result = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let lcp = null;
          new PerformanceObserver((list) => {
            const e = list.getEntries();
            lcp = e[e.length - 1];
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          setTimeout(() => {
            const nav = performance.getEntriesByType('navigation')[0];
            const fcp = performance.getEntriesByType('paint').find((p) => p.name === 'first-contentful-paint')?.startTime;
            const el = lcp?.element;
            const cls = el?.classList?.[0];
            resolve({
              fcp: Math.round(fcp),
              lcp: lcp ? Math.round(lcp.startTime) : null,
              lcpElement: el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : cls ? `.${cls}` : ''}` : null,
              // An LCP entry for text has no url; a picture's names its file.
              lcpIsText: lcp ? !lcp.url : null,
              domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
              load: Math.round(nav.loadEventStart),
              map: window.__mapAt ? Math.round(window.__mapAt) : null,
            });
          }, 300);
        }),
    );
    // Then until nothing has been in flight for a second (fonts, lazy pictures, the
    // tour's after-load scripts), at most 20 s more, or until the page moves on.
    const quietBy = Date.now() + 20_000;
    while (leftAt === null && Date.now() < quietBy && (inFlight.size > 0 || Date.now() - lastActivity < 1000)) {
      await page.waitForTimeout(100);
    }
    const first = Math.min(...[...reqs.values()].map((r) => r.start));
    const requests = [...reqs.values()]
      .map((r) => ({
        url: r.url.slice(0, 70),
        kB: r.bytes != null ? +(r.bytes / 1000).toFixed(1) : null,
        startMs: Math.round((r.start - first) * 1000),
        endMs: r.end ? Math.round((r.end - first) * 1000) : null,
      }))
      .sort((a, b) => a.startMs - b.startMs);
    const bytes = [...reqs.values()].reduce((s, r) => s + (r.bytes || 0), 0);
    return { ...result, transferredKB: +(bytes / 1000).toFixed(1), status: response?.status() ?? null, movedOn: leftAt !== null, requests };
  } finally {
    await page.close();
    if (!context) await ctx.close();
  }
}

// Run as a script (not when imported by perf-all.mjs). Each run is a fresh browser
// context, so the cache is empty every time; results print as one JSON line per run.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const BASE = (process.env.BASE || 'http://localhost:8080').replace(/\/$/, '');
  const pagePath = process.argv[2] || '/';
  const runs = Number(process.argv[3] || 3);
  const verbose = process.env.VERBOSE === '1';
  const browser = await chromium.launch();
  try {
    for (let i = 0; i < runs; i += 1) {
      const { requests, ...result } = await measure(browser, BASE + pagePath);
      console.log(pagePath, JSON.stringify(result));
      if (verbose) console.table(requests);
    }
  } finally {
    await browser.close();
  }
}
