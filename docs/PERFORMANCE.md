# Performance (§16)

Budgets for public pages: under 1 MB on first load; main content visible within 5 s on
Chrome DevTools' "3G" preset (about 400 kbps, 2,000 ms latency) with a 4x CPU slowdown;
Home in two stages (tour HTML, canvas renderer, `coastline.js` and the inline pin data
first; Lenis and MapLibre after first paint, MapLibre skipped on slow links).

Phase 5 recorded Home, the page closest to the budget. Phase 9 extends this file to
every public page and the field app's 250 KB budget (§10.12), measured on the deployed
site.

## Method

`node scripts/perf-3g.mjs <path> <runs>` (`BASE=` the server; `VERBOSE=1` prints the
waterfall). It sets the preset through the DevTools protocol, disables the cache, opens
the page at 1440x900 and reports first contentful paint (FCP), largest contentful paint
(LCP) and its element, DOMContentLoaded, load, and `map`: when the tour's canvas first
has pixels.

Run locally (demo data, `NODE_ENV` development) two ways, because the protocol changes
the result: plain HTTP/1.1 to Node (Chrome opens at most six connections, so requests
queue), and HTTP/2 through a local TLS front (all requests share the link at once, as
they will behind the load balancer, which speaks HTTP/2 to browsers).

## Home (P5)

| Build | Protocol | FCP = LCP (`span#w1`, the hero title) | Canvas map | Transferred |
|---|---|---|---|---|
| Before: `compression` quality 4, body-font preload | HTTP/1.1 | 5.18–5.34 s | 10.6–10.7 s | 169 kB |
| After (below) | HTTP/1.1 | 4.80–4.94 s | 10.5–10.7 s | 160 kB |
| After (below) | HTTP/2 | 4.78–4.84 s | 7.9–8.0 s | 145 kB |
| Tried: after + `modulepreload` for the tour's five imports | HTTP/2 | 5.25–5.37 s | 5.4–5.6 s | 145 kB |
| Tried: after + `modulepreload` | HTTP/1.1 | 4.87–4.92 s | 6.9 s | 160 kB |

Other pages, after: About 4.60–4.68 s, Our work 4.67 s, a project page 4.72 s (FCP = LCP).

### What decides it

On this link every byte fetched beside the render-blocking stylesheets (`site.css`,
`tour.css`, `/brand.css`) delays the first paint; the browser shares the 50 kB/s
between all open requests, whatever their priority (`fetchpriority="low"` changed
nothing). So the changes cut bytes in that window:

- **The site's CSS and JS are served brotli quality 11** (`brotliStatic` in
  `src/app.js`, compressed once per file and kept in memory): `site.css` 11.3 → 9.3 kB,
  `tour.css` 7.1 → 6.0 kB, `tour.js` 13.9 → 11.8 kB. Pages keep `compression`'s
  quality 4, which suits responses built per request.
- **Home leaves out the body font's preload** (`preloadFont: false`): 12 kB less beside
  the CSS. `font-display: swap` shows the text at once in the fallback face either way.
  Other pages keep it; they have room.
- **No `modulepreload` for the tour's imports.** It draws the map about 2.5 s sooner,
  but over HTTP/2 those 24 kB share the link with the CSS and the hero misses 5 s. The
  canvas map still loads in the first stage (before Lenis and MapLibre), one round trip
  after the first paint. Revisit if the deployed numbers leave room.

Repeat visits: `?v=` files are cached for a year; the tour's imports are revalidated
(`no-cache` plus an ETag, so a 304) so a new `tour.js` is never paired with an old
module after a deploy.

## Field app first load (2026-12-01)

Measured with `scripts/perf-3g.mjs /field/` (DevTools "3G": 2,000 ms latency, about
400 kbps, CPU slowed 4x, empty cache), three runs each, against a local server and
confirmed against the preview on AWS. The team asked whether a separate
`field.` subdomain would load faster for staff in the Solomon Islands. It would not:
it would be served by the same servers in Sydney, the closest AWS Region. These two
changes do help:

| | First paint | App ready (modules run) | Transferred |
|---|---:|---:|---:|
| Before | 9.6 s | 9.6 s | 74 KB |
| After | 4.5 s | 7.4 s | 74 KB |

- **The "Opening…" line is in the HTML.** Before, it was empty until `app.js` had run,
  so nothing painted until every module had arrived.
- **Every module is preloaded.** `photo.js`, `photo-worker.js`, `minimap.js`,
  `version.js` and `/js/map/coastline.js` were found only after `app.js` itself had
  downloaded, which cost extra round trips of 2 s each on this preset.

The whole app is 74 KB (well under the 250 KB budget, §10.12). After the first visit the
service worker serves it from the phone, so it opens at once and works offline.
`APP_VERSION` went to `1.0.0-p9.1` so phones pick up the new shell.

## Still to measure (phase 9)

- Every public page on the deployed site (HTTP/2, real TLS), and the 1 MB first-load
  total per page.
- The field app's first load against 250 KB: done above (74 KB).
