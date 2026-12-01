// The §16 load-time check, repeatable: Chrome DevTools' "3G" preset (2,000 ms latency,
// about 400 kbps each way) with a 4x CPU slowdown, an empty cache and a 1440x900 window.
//
//   node scripts/perf-3g.mjs [path=/] [runs=3]        BASE=http://localhost:8080 by default
//   VERBOSE=1 node scripts/perf-3g.mjs /              also prints every request (a waterfall)
//
// Prints per run: first contentful paint, largest contentful paint and its element,
// DOMContentLoaded, load, and `map`: when the Home tour's canvas first has pixels (the
// canvas renderer, §7.12 rule 3). Results are recorded in docs/PERFORMANCE.md.
//
// Against a TLS server (the deployed site, or a local HTTP/2 front) set BASE to its
// https:// address; certificate errors are ignored so a self-signed local front works.
import { chromium } from '@playwright/test';

const BASE = (process.env.BASE || 'http://localhost:8080').replace(/\/$/, '');
const pagePath = process.argv[2] || '/';
const runs = Number(process.argv[3] || 3);
const verbose = process.env.VERBOSE === '1';

const browser = await chromium.launch();
try {
  for (let i = 0; i < runs; i += 1) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: 50000, uploadThroughput: 50000, connectionType: 'cellular3g' });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    const reqs = new Map();
    cdp.on('Network.requestWillBeSent', (e) => reqs.set(e.requestId, { url: e.request.url.replace(BASE, ''), start: e.timestamp }));
    cdp.on('Network.loadingFinished', (e) => {
      const r = reqs.get(e.requestId);
      if (r) Object.assign(r, { bytes: e.encodedDataLength, end: e.timestamp });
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

    await page.goto(BASE + pagePath, { waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(1500);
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
            resolve({
              fcp: Math.round(fcp),
              lcp: lcp ? Math.round(lcp.startTime) : null,
              lcpElement: lcp?.element ? `${lcp.element.tagName.toLowerCase()}${lcp.element.id ? `#${lcp.element.id}` : ''}` : null,
              domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
              load: Math.round(nav.loadEventStart),
              map: window.__mapAt ? Math.round(window.__mapAt) : null,
            });
          }, 300);
        }),
    );
    const first = Math.min(...[...reqs.values()].map((r) => r.start));
    const rows = [...reqs.values()]
      .map((r) => ({
        url: r.url.slice(0, 70),
        kB: r.bytes != null ? +(r.bytes / 1024).toFixed(1) : null,
        startMs: Math.round((r.start - first) * 1000),
        endMs: r.end ? Math.round((r.end - first) * 1000) : null,
      }))
      .sort((a, b) => a.startMs - b.startMs);
    const kB = rows.reduce((s, r) => s + (r.kB || 0), 0).toFixed(1);
    console.log(pagePath, JSON.stringify({ ...result, transferredKB: Number(kB) }));
    if (verbose) console.table(rows);
    await ctx.close();
  }
} finally {
  await browser.close();
}
