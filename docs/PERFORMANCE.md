# Performance (§16)

## Budgets

| What | Budget | Source |
|---|---|---|
| Every public page, first load | Under 1 MB transferred: HTML, CSS, JS, fonts and above-the-fold images | §16 |
| Every public page | Main content visible within 5 s on Chrome DevTools' "3G" preset (about 400 kbps, 2,000 ms latency) with a 4× CPU slowdown | §16 |
| Home | Two stages: the tour HTML, the canvas renderer, `coastline.js` and the inline pin data first; Lenis and MapLibre after first paint, MapLibre skipped on slow links | §16, §7.12 |
| Field app, first load | At most 250 KB transferred, not counting photos | §10.12 |
| Admin | None. Recorded below for information | |

**"Main content visible"** is the page's heading and its introduction (docs/DECISIONS.md
§50). It is measured as the first contentful paint (FCP), or as the largest contentful
paint (LCP) when the largest paint is text. All of a page's text paints at once (the
web fonts swap in later, `font-display: swap`), so FCP is when the heading and
introduction appear. The banner photo behind an inner page's heading is decoration
(`aria-hidden`, under a dark wash) and may arrive after 5 s; its time is the LCP
reported beside FCP. On Home the heading is the tour's title (`span#w1`), which is
both FCP and LCP.

## Summary (1 December 2026)

These figures were measured on phase 9 before main's site changes of 2026-12-01 were
merged into it (DECISIONS §45 to §49). Since then five of the measured pages are gone
(the three Donate paths, Nonprofits and the Project board), `/our-businesses` redirects
to Our impact, and About, Our impact, Contact, Get involved, Donate and Home changed.
`tests/api/budgets.test.js` (bytes, images and caching on every page) passes on the
merged site; the times have not been measured again ("Still open").

- **Every public page meets both budgets, measured locally.** The heading and
  introduction are visible in 4.34–4.68 s over HTTP/2 (at least 320 ms to spare) and
  4.37–4.73 s over HTTP/1.1. Before phase 9 they took 4.39–5.03 s over HTTP/2 and
  4.32–5.08 s over HTTP/1.1, and 4 (HTTP/2) and 9 (HTTP/1.1) pages missed 5 s. A first
  load transfers 47–307 kB (budget 1 MB; at most 329 kB counting every font the CSS
  declares, `tests/api/budgets.test.js`).
- **Home** shows its title at 4.68 s and draws the canvas map at 8.65 s, before Lenis
  and MapLibre (§16's two stages).
- **The field app's shell is 114.5 kB** compressed on the merged tree (budget 250 KB;
  108.8 kB on phase 9, before main's field app work added `tasks.js`); its "Opening…"
  line painted at 4.92 s over HTTP/2 on phase 9 (§10.12 sets no time budget).
- **The deployed site has not been measured with these changes.** When it was measured
  the preview ran commit `ab41d67`, and it has since been redeployed from GitHub main,
  which does not have phase 9 either. There the same preset reads 0.25–0.47 s slower,
  because the real round trip to Sydney is added to the preset's (Method): 4.69–5.38 s
  before these changes, 22 of 23 pages over 5 s. It has to be measured again once phase
  9 is deployed, and until then the budgets are met locally only.
- **Admin** (information only): sign-in page 4.34 s, the admin's first screen 4.31 s.

## Method

Three scripts, all read-only GETs apart from the optional staff sign-in:

- `node scripts/perf-3g.mjs <path> [runs]` loads one page with the §16 preset through
  the DevTools protocol (2,000 ms latency, 50,000 bytes/s each way, 4× CPU slowdown),
  an empty and disabled cache and a 1440×900 window, and prints FCP, LCP and its
  element (and whether it is text), DOMContentLoaded, load, `map` (when the Home tour's
  canvas first has pixels) and the bytes transferred (kB of 1,000 bytes, headers
  included, as DevTools counts them). `VERBOSE=1` prints the waterfall.
- `node scripts/perf-all.mjs [runs]` runs it over every page: the fixed public pages
  (`PUBLIC_PAGE_PATHS` in `src/routes/public.js`), the three Our work areas, the first
  project, business and university application form linked from the pages that list
  them, `/login`, a 404, the field app (`/field/`) and `/admin` after signing in
  (`PERF_EMAIL`, `PERF_PASSWORD`, `PERF_TOTP_SECRET`: a test account on a local
  database). It prints the median of the runs (3 by default) and pass or fail for
  1 MB and 5 s, and `OUT=file.json` keeps every run.
- `node scripts/h2-front.mjs [port] [backend]` is a local HTTP/2 front: TLS with a
  self-signed certificate made at start-up and kept in memory (nothing written to
  disk), forwarding over keep-alive HTTP/1.1 to the app, as the load balancer does
  (§17.6). Chrome sends a page's requests over one HTTP/2 connection at once, but
  opens at most six HTTP/1.1 connections and queues the rest, so the protocol changes
  the order things load in.

Each page is measured three ways:

1. **Local, HTTP/1.1** straight to Node (`BASE=http://localhost:<port>`).
2. **Local, HTTP/2** through the front (`BASE=https://localhost:<front port>`). This is
   the setup the budgets are judged on, with at least 250 ms to spare under 5 s
   (DECISIONS §50).
3. **The deployed preview** (HTTP/2 through the load balancer in Sydney). DevTools adds
   its 2,000 ms to every request on top of the real network, so a remote measurement
   counts the real round trips as well as the preset's. From the measuring machine the
   real round trip to Sydney was about 165 ms (`curl` on 2026-12-01: TCP connect
   165–179 ms, TLS done 326–345 ms, first byte 489–511 ms), and a first paint waits
   for about four of them (connection, TLS, the page, the stylesheet). Before these
   changes the preview read 0.25–0.47 s slower than local HTTP/2, page by page (one run
   on the preview against the median of three locally).

Local runs use the demo seed (`db/seed.sql` and `db/seed-demo.sql`) on a scratch
database with `NODE_ENV=development`; the server's own time (10–50 ms a request) is
small beside the preset's 2 s. "Before" is commit `ab41d67` (the build on the
preview), run from a copy of that commit; "after" is the phase 9 worktree with this
workstream's changes and the other phase 9 workstreams' changes as they stood during
the run (for example `site.css` grew from 10.7 to 10.8 kB compressed).

## Every page

Median of 3 runs; the times are "main content visible" as defined above, which is the
FCP on every page (the largest paint is either text that paints with it, or the banner
photo). "Before" is the same setup on commit `ab41d67`. "Transferred" is everything the
page fetched until the network had been quiet for a second, fonts and the banner photo
included (on Home also Lenis, loaded after `load`). These are phase 9's pages, measured
before main's site changes were merged: the three Donate paths, Nonprofits, the Project
board and the Our businesses list are no longer pages (Summary).

| Page | Before, HTTP/2 | After, HTTP/2 | After, HTTP/1.1 | LCP after, HTTP/2 (element) | Transferred after | 1 MB | 5 s |
|---|---:|---:|---:|---|---:|:-:|:-:|
| `/` | 4.80 s | **4.68 s** | 4.71 s | 4.68 s (span#w1, text; canvas map 8.65 s) | 153.2 kB | pass | pass |
| `/about` | 4.88 s | **4.48 s** | 4.54 s | 10.48 s (banner photo) | 215.6 kB | pass | pass |
| `/about/impact` | 4.92 s | **4.53 s** | 4.64 s | 11.74 s (banner photo) | 275.5 kB | pass | pass |
| `/about/accountability` | 4.85 s | **4.49 s** | 4.54 s | 9.14 s (banner photo) | 147.6 kB | pass | pass |
| `/our-businesses` | 4.88 s | **4.50 s** | 4.60 s | 9.91 s (banner photo) | 186 kB | pass | pass |
| `/contact` | 5.03 s | **4.62 s** | 4.72 s | 11.68 s (banner photo) | 278.5 kB | pass | pass |
| `/get-involved` | 4.91 s | **4.52 s** | 4.68 s | 9.62 s (banner photo) | 170.6 kB | pass | pass |
| `/get-involved/donate` | 4.92 s | **4.54 s** | 4.67 s | 10.84 s (banner photo) | 232.2 kB | pass | pass |
| `/get-involved/donate/individuals` | 5.02 s | **4.66 s** | 4.73 s | 9.67 s (banner photo) | 176.9 kB | pass | pass |
| `/get-involved/donate/businesses` | 4.92 s | **4.64 s** | 4.72 s | 9.58 s (banner photo) | 173.5 kB | pass | pass |
| `/get-involved/donate/nonprofits` | 4.95 s | **4.59 s** | 4.66 s | 10.18 s (banner photo) | 205.2 kB | pass | pass |
| `/get-involved/universities` | 5.02 s | **4.66 s** | 4.70 s | 10.12 s (banner photo) | 201 kB | pass | pass |
| `/get-involved/nonprofits` | 5.01 s | **4.68 s** | 4.64 s | 10.16 s (banner photo) | 202.7 kB | pass | pass |
| `/get-involved/project-board` | 4.94 s | **4.59 s** | 4.58 s | 10.49 s (banner photo) | 211 kB | pass | pass |
| `/privacy` | 4.92 s | **4.54 s** | 4.54 s | 9.10 s (banner photo) | 146 kB | pass | pass |
| `/accessibility` | 4.96 s | **4.48 s** | 4.64 s | 10.60 s (banner photo) | 223.7 kB | pass | pass |
| `/our-work/education` | 4.93 s | **4.57 s** | 4.67 s | 9.52 s (banner photo) | 165.4 kB | pass | pass |
| `/our-work/basic-needs` | 4.97 s | **4.56 s** | 4.58 s | 10.42 s (banner photo) | 209.6 kB | pass | pass |
| `/our-work/job-creation` | 4.99 s | **4.51 s** | 4.60 s | 12.31 s (banner photo) | 306.8 kB | pass | pass |
| `/projects/… (a project)` | 5.00 s | **4.55 s** | 4.61 s | 8.28 s (banner photo; canvas map 8.51 s) | 138.3 kB | pass | pass |
| `/our-businesses/… (a business)` | 4.96 s | **4.51 s** | 4.52 s | 8.26 s (banner photo) | 107.4 kB | pass | pass |
| `/get-involved/universities/apply/… (a form)` | 4.85 s | **4.60 s** | 4.72 s | 4.60 s (h1.page-hero__title, text) | 94.3 kB | pass | pass |
| `/login` | 4.39 s | **4.34 s** | 4.37 s | 4.34 s (p.field__help, text) | 47.5 kB | pass | pass |
| `404 page` (404) | 4.73 s | **4.47 s** | 4.55 s | 4.47 s (h1, text) | 84.7 kB | pass | pass |

**Machine load matters.** The preset slows the page's CPU 4× on top of whatever else the
measuring machine is doing, so a busy machine lengthens the time between the CSS
arriving and the first paint. `perf-all` prints the load average with each page. During
the "after" runs above it was 3.2–8.9 (1-minute average, 10 cores) over HTTP/2 and
6.0–20.9 over HTTP/1.1. A run of the inquiry-form pages at a load of about 12–15, while other
test suites ran on the same machine, put Contact at 5.03 s and Universities at 4.80 s
(median of 5); at a load of about 4 they are 4.62 s and 4.66 s. Measure on a quiet
machine.

### The deployed preview (before: commit `ab41d67`)

One run each on 2026-12-01, HTTP/2 through the load balancer, measured from the same
machine as the local runs (about 165 ms from Sydney). The preview's university board
listed no open problem, so no application form was measured, and `/admin` needs a
staff account there.

| Page | FCP | LCP (element) | Transferred | 5 s |
|---|---:|---|---:|:-:|
| `/` | 5.27 s | 5.27 s (span#w1, text) | 163.1 kB | FAIL |
| `/about` | 5.21 s | 10.00 s (banner photo) | 276.6 kB | FAIL |
| `/about/impact` | 5.32 s | 10.78 s (banner photo) | 309.7 kB | FAIL |
| `/about/accountability` | 5.27 s | 8.31 s (banner photo) | 211.2 kB | FAIL |
| `/our-businesses` | 5.27 s | 9.64 s (banner photo) | 253.7 kB | FAIL |
| `/contact` | 5.38 s | 11.08 s (banner photo) | 334.3 kB | FAIL |
| `/get-involved` | 5.29 s | 9.25 s (banner photo) | 236 kB | FAIL |
| `/get-involved/donate` | 5.25 s | 10.30 s (banner photo) | 289.7 kB | FAIL |
| `/get-involved/donate/individuals` | 5.28 s | 8.92 s (banner photo) | 228.8 kB | FAIL |
| `/get-involved/donate/businesses` | 5.28 s | 9.28 s (banner photo) | 245.8 kB | FAIL |
| `/get-involved/donate/nonprofits` | 5.38 s | 9.67 s (banner photo) | 264.5 kB | FAIL |
| `/get-involved/universities` | 5.33 s | 9.82 s (banner photo) | 270.6 kB | FAIL |
| `/get-involved/nonprofits` | 5.38 s | 9.67 s (banner photo) | 263.9 kB | FAIL |
| `/get-involved/project-board` | 5.35 s | 10.39 s (banner photo) | 289.8 kB | FAIL |
| `/privacy` | 5.21 s | 7.96 s (banner photo) | 208.1 kB | FAIL |
| `/accessibility` | 5.22 s | 10.12 s (banner photo) | 282.4 kB | FAIL |
| `/our-work/education` | 5.28 s | 9.25 s (banner photo) | 235.3 kB | FAIL |
| `/our-work/basic-needs` | 5.28 s | 10.02 s (banner photo) | 275.8 kB | FAIL |
| `/our-work/job-creation` | 5.30 s | 11.64 s (banner photo) | 356.1 kB | FAIL |
| `/projects/… (a project)` | 5.25 s | 5.41 s (banner photo) | 146.7 kB | FAIL |
| `/our-businesses/… (a business)` | 5.27 s | 5.41 s (banner photo) | 113.4 kB | FAIL |
| `/login` | 4.69 s | 4.69 s (p.field__help, text) | 50.1 kB | pass |
| `404 page` (404) | 5.05 s | 5.05 s (h1, text) | 89.9 kB | FAIL |
| `/field/` | 5.27 s | 5.27 s (p#opening, text) | 73.4 kB | n/a |

## Field app (§10.12: 250 KB)

**Within budget.** On its first visit the service worker precaches the shell: the
page, its ten modules (main's field app work added `tasks.js`), `field.css`, the manifest,
four icons and `/js/map/coastline.js`. Those 18 files plus `sw.js` come to 114.5 kB
compressed on the merged tree, headers included (108.8 kB for 17 files plus `sw.js` on
phase 9; `tests/api/budgets.test.js`; the precache list is `SHELL` in `public/field/sw.js`).
What the page itself fetches is 65.7 kB over HTTP/2 (after it has loaded, it sends a
signed-out visitor to `/login`; the figures below stop there).

The shell (`public/field/index.html`) is static on purpose: the service worker serves it
from its cache, and the CSP allows no inline script or style, so `app.js` fills in every
word from `strings.json` (`data-t*` attributes). The "Opening…" line ships in the HTML,
and every module `app.js` needs is preloaded (`modulepreload`) in its `<head>`, so a slow
link fetches them all at once rather than one import level at a time. (This note used
to be an HTML comment at the top of the shell; it moved here so the page itself carries
no developer notes, final sweep BB-12.)

| Build | Where | First paint ("Opening…", `p#opening`) | Modules run (DOMContentLoaded) | Transferred by the page |
|---|---|---:|---:|---:|
| `1.0.0-p9.1` (commit `ab41d67`) | local, HTTP/1.1 | 4.61 s | 7.39 s | 76.1 kB |
| `1.0.0-p9.1` | local, HTTP/2 | 4.92 s | 5.50 s | 65.1 kB |
| `1.0.0-p9.2` (the phase 9 worktree) | local, HTTP/1.1 | 4.64 s | 7.33 s | 77.4 kB |
| `1.0.0-p9.2` (the phase 9 worktree) | local, HTTP/2 | 4.92 s | 5.50 s | 65.7 kB |
| `1.0.0-p9.1` | the preview | 5.27–5.38 s | 5.98–6.01 s | 72.7–73.4 kB |

**The preview's build.** On 2026-12-01, during these measurements, the preview
served `APP_VERSION` `1.0.0-p9.1` (`/field/version.js`), and its pages' asset versions
matched commit `ab41d67` (`site.css?v=2674a8fa2e`, `nav.js?v=60a5954e0c`). The phase 9
plan recorded that earlier the same day it still served `1.0.0-p4.2` (first paint
9.97 s, 71 KB). The earlier line in this file, "4.5 s … confirmed against the preview on
AWS", does not hold for the preview: there the first paint is 5.3 s, because the real
round trip to Sydney comes on top of the preset (Method); 4.5 s matches a local
HTTP/1.1 measurement (4.61 s today, with the modules run at 7.39 s, the "7.4 s" recorded
then).

Over HTTP/2 the "Opening…" line waits for `field.css` (5.4 kB), which shares the link
with `app.js` and the nine modules preloaded beside it (57 kB), all requested at the
same moment, so it arrives at about 4.9 s. Over HTTP/1.1 at most six requests share the
link at a time, so the stylesheet gets a larger share and paints sooner, and the
modules run later. §10.12 sets no time budget for the field app.

## Admin first load (information only)

§16 sets no admin budget. Measured the same way, signed in as a test admin on the
local demo database (the sign-in itself at full speed):

| Page | Before, HTTP/2 | After, HTTP/2 | After, HTTP/1.1 | Transferred after, HTTP/2 |
|---|---:|---:|---:|---:|
| `/login` | 4.39 s | 4.34 s | 4.37 s | 47.5 kB |
| `/admin` (signed in) | 4.41 s | 4.31 s | 4.44 s | 48.5 kB |

The sign-in page (the bare layout) loads `site.css` and `/brand.css` and no script;
the admin's first screen loads `admin.css` (5.6 kB) and `shell.js` (4.0 kB), then the
fonts.

## What changed in phase 9, and why

On a 50 kB/s link every byte fetched beside the render-blocking stylesheets delays the
first paint. Chrome's network emulation shares the link evenly between open requests
whatever their priority (`fetchpriority` changes nothing), and every request waits the
preset's 2 s before its first byte, so the stylesheets' bytes arrive at about 4.1 s
together with everything else requested at the same moment. The changes take bytes
out of that window.

1. **The banner photo loads lazily, without `fetchpriority="high"`**
   (`src/views/partials/public/page-hero-bg.ejs`). It was eager and high priority, so
   the 120–250 kB JPEG was requested at the same moment as `site.css` and took most of
   the link. A lazy image is requested once the page is laid out, that is once the CSS
   has arrived, so the heading paints first on the dark banner and the photo appears
   behind it later (the inner pages' LCP, which is that photo, moved from 5.1–11.2 s to
   8.3–12.4 s over HTTP/2). About, over HTTP/2: 4.88 s before; 4.77 s with this change
   alone (one run).
2. **Smaller banner photos** (`scripts/make-hero-variants.mjs`,
   `public/img/heroes/<name>-{640,960,1400}.webp`). Each starting photo has WebP copies
   640, 960 and 1400 px wide at quality 0.6 (it sits under a 60–90 % dark wash),
   offered through `<picture>` with `sizes="100vw"` by `cms.img`; the JPEG is the
   fallback. The 1400 px copies total 2,026 kB against 3,014 kB of JPEG (About's
   185 → 130 kB; on a 360 px phone the 640 or 960 px copy, 11–109 kB). Pages with a
   banner photo now transfer 107–307 kB (107–349 kB before). A photo the owner picks
   from the media library keeps `/media/:id?size=full`.
3. **No page preloads the body font** (`src/views/layouts/public.ejs`; Home already
   didn't). The 12 kB preload shared the window with the CSS; `font-display: swap`
   shows the text at once in the fallback face, and the font is fetched when the CSS
   asks for it. About, over HTTP/2: 4.77 s → 4.54 s (one run each); 4.48 s, the median
   of 3 in the final run, with both changes.
4. **Home asks for the tour's JavaScript after the CSS** (`public/js/map/boot.js`, next
   section): 4.89–4.92 s → 4.70 s over HTTP/2 (4.68 s in the final run).
5. **Versioned URLs for the banner photos and `/brand.css`** (Caching, below). These
   change repeat visits, not the first load measured here.
6. **A project's or business's own banner photo has its real width and height** (it
   carried the thumbnail's).

Tools added: `scripts/perf-all.mjs`, `scripts/h2-front.mjs` and
`tests/api/budgets.test.js`; `scripts/perf-3g.mjs` became importable and reports the
LCP element's class, whether it is text, and the bytes in kB of 1,000.

## Home: what was tried

§16 puts the canvas renderer in the first stage, before Lenis and MapLibre. Before,
`tour.js` (11.5 kB) was a module in `<head>`, fetched beside the three stylesheets, and
its five imports (20 kB) were found only once it had arrived. Each variant over HTTP/2,
FCP of each run, on the phase 9 worktree:

| Variant | FCP (`span#w1`, the title) | Canvas map | Kept |
|---|---|---|---|
| `tour.js` in `<head>` (as before) | 4.89, 4.92, 4.92 s | 8.13–8.17 s | |
| `boot.js` in `<head>`; once the CSS is in, it adds `modulepreload` for the five imports and imports `tour.js` | 4.70, 4.70, 4.70 s | 8.68–8.70 s | yes |
| `boot.js` importing `tour.js` only (its imports found after it arrives) | 4.72, 4.75 s | not drawn 10 s in | no: a second round trip before the map |
| As kept, and `nav.js` also from `boot.js` instead of `<head>` | 4.62, 4.67, 4.68 s | 8.60–8.76 s | no: about 50 ms, and the top bar's menu toggles would appear about 2 s after the first paint |

`boot.js` runs only once the stylesheets are in, because browsers hold module scripts
until then, so its requests start at the first paint. The map draws about 0.5 s later
than before because the tour's 32 kB now share the link with the five web fonts
(67 kB), which are requested at the same moment; it is still drawn before Lenis loads
(after `load`) and MapLibre is never loaded on this preset (§7.12 rule 3). Moving the
`<script>` for `tour.js` to the end of `<body>` was not measured: Home's HTML (5.9 kB
compressed) arrives in one piece at about 2.1 s, so the browser finds a script at the
end of the body as early as one in the head. Repeat visits: `boot.js` is cached for a
year; `tour.js` and its imports are revalidated together in one round trip (304s).

## Images (§16 "Images and caching")

Checked on every public page by `tests/api/budgets.test.js`, and by hand in the
waterfalls:

- **Width and height** on every `<img>`, so nothing moves as pictures load. A project's
  or business's own banner photo now carries its full-size width and height (it had
  the thumbnail's, `recordBanner` in `src/routes/public.js`).
- **Lazy loading below the fold:** every picture outside the top bar and the first
  block of the page is `loading="lazy"`. The banner photo at the top is lazy as well,
  on purpose (above).
- **Thumbnails in lists:** every library photo in a list (Our impact, Our work, Our
  businesses, the project board, a project's photos) is `/media/:id?size=thumb`, at
  most 400 px. Only a project's or business's banner uses `size=full`.
- **Full size at most 1600 px:** every `width` and every `srcset` width is at most
  1600; the starting banner photos are 1400 px wide (Our impact's 1600), and their
  copies 640, 960 and 1400. Library photos are resized to at most 1600 px when they are
  uploaded (`tests/api/media-library.test.js`).

## Caching (§16)

- Every static file a public page links is versioned and served
  `public, max-age=31536000, immutable` (the one exception, the sign-in page's
  `/brand.css`, is under Still open): `?v=<hash of the file>` from `asset()` for the
  site's CSS and JS, the banner photos and their copies (now also through `cms.img`),
  and `/brand.css?v=<hash of the stylesheet>`; `/fonts/`, `/vendor/` and `/brand/v1/`
  carry their version in the path. The tour's imports are asked for without `?v=` and
  are `no-cache` with an ETag, so a deploy never pairs a new `tour.js` with an old
  module; a repeat visit revalidates them in one round trip (304s). The crop rules for
  the starting banner photos in `site.css` match the start of the photo's address
  (`.page-hero__bg-img[src^='/img/heroes/about.jpg']`), so they still apply with `?v=`.
- **`/brand.css`** was `max-age=60`: a returning visitor paid a render-blocking
  revalidation (2 s on the preset) on every page after the first minute. Pages now link
  `/brand.css?v=<hash>`, cached for a year when the hash is the stylesheet's own; any
  other `?v=` (an instance whose 30 s content cache has not caught up, an old link) and
  the plain address keep `max-age=60`, so a colour is never pinned for a year under the
  wrong address. Staff previews still use `?preview=1`, never cached.
- Pages are `no-cache` (the sign-in pages `no-store`).
- `tests/api/budgets.test.js` checks every URL on every page, and that each answers
  with the year-long cache.

## Regression guard: `tests/api/budgets.test.js`

Without a browser, for every page in the table above: the compressed bytes on the wire
(headers included) of the HTML, the render-blocking stylesheets and every font they
declare (an upper bound: the browser fetches only the faces it uses), any preloaded
font, every script and the modules it imports (Home's `boot.js`, `tour.js` and the
five imports), and the pictures above the fold at the largest size offered, must total
at most 1 MB. The field app's precached shell plus `sw.js` must be at most 250 KB.
It also checks the image and caching rules above, and that `boot.js` preloads exactly
the modules `tour.js` imports. Totals it printed on 2026-12-01: 109.0 kB (`/login`) to
328.6 kB (Our work → Job creation) per page, Home 164.1 kB, and the field app's shell
108.8 kB (18 files) on phase 9; on the merged tree it prints 114.5 kB (19 files).

## Still open

- **The merged site has not been measured.** Run `node scripts/perf-all.mjs` (through
  `scripts/h2-front.mjs`, on a quiet machine) on the merged tree and replace "Every
  page" with its figures; it finds today's pages itself (`PUBLIC_PAGE_PATHS`, the Our
  work pages, a project, a business through its project, an application form).
- **The deployed site has not been measured with these changes.** The preview ran
  commit `ab41d67` when it was measured, and GitHub main (still without phase 9) since.
  Once phase 9 is deployed, run `BASE=https://<preview host>
  node scripts/perf-all.mjs` and record the figures here. Before these changes the
  preview read 0.25–0.47 s above the local HTTP/2 figures, page by page (Method), so
  the slowest pages (Home and the inquiry-form pages, 4.59–4.68 s locally) may still
  read just over 5 s there when measured from this machine.
- **The pages with the inquiry form were the slowest** (Contact, the three donor pages,
  Universities, Nonprofits, as measured; today the form is on Contact, Get involved and
  Donate only, DECISIONS §45 and §49): their HTML is the largest (9–10 kB compressed) and
  `forms.js` (3.2 kB) is fetched beside the CSS and runs before the first paint. With
  `forms.js` blocked, Universities' first paint went from 4.63–4.80 s to 4.56–4.58 s
  (three runs each, HTTP/2). Loading it after the first paint, as `boot.js` does for
  the tour, is the next step for those pages (`src/views/partials/public/inquiry-form.ejs`,
  `public/js/site/forms.js`).
- **A Home hero picture chosen by the owner** (`home.hero.image`) is rendered with
  `loading="eager"` (`src/views/partials/public/tour-stage.ejs`), so it would share the
  window with the CSS as the banner photos did. With the demo seed's 17.5 kB picture set
  as Home's hero picture, Home's title painted at 4.90–4.92 s instead of 4.68 s over
  HTTP/2; a photo from the media library (up to 1600 px) is larger and would cost more.
  Without `loading="eager"` (`cms.img` makes it lazy) it would load after the CSS, as
  the banner photos now do.
- **The sign-in pages and the pin editor link the plain `/brand.css`** (`max-age=60`):
  `src/views/layouts/bare.ejs` and `src/views/admin/map/index.ejs` can use
  `cms.brandCssHref()` as the public layout does. `tests/api/budgets.test.js` lists
  `/login`'s `/brand.css` as the one known exception.
- **LCP on inner pages is the banner photo, at 8.3–12.4 s.** By the definition above it
  is not the main content; it is reported so it is not lost.
- **The one larger step left is inlining the critical CSS** in each page. The first
  paint waits two round trips of the preset (the page, then `site.css`), 4 s of the
  4.3–4.7 s. Inlining would remove the second, at the cost of sending the CSS with every
  page instead of once, and it needs the CSP (§15) to allow that inline stylesheet by
  its hash. Not done: it changes the CSP and `site.css`'s delivery, which are other
  workstreams' files, and the budgets are met without it.

## Earlier measurements

### Home (phase 5)

| Build | Protocol | FCP = LCP (`span#w1`, the hero title) | Canvas map | Transferred |
|---|---|---|---|---|
| Before: `compression` quality 4, body-font preload | HTTP/1.1 | 5.18–5.34 s | 10.6–10.7 s | 169 kB |
| After: brotli quality 11 for CSS and JS, no font preload on Home | HTTP/1.1 | 4.80–4.94 s | 10.5–10.7 s | 160 kB |
| After | HTTP/2 | 4.78–4.84 s | 7.9–8.0 s | 145 kB |
| Tried: after + `modulepreload` for the tour's five imports in `<head>` | HTTP/2 | 5.25–5.37 s | 5.4–5.6 s | 145 kB |
| Tried: after + `modulepreload` | HTTP/1.1 | 4.87–4.92 s | 6.9 s | 160 kB |

Phase 5 also moved the site's CSS and JS to brotli quality 11 (`brotliStatic` in
`src/app.js`, compressed once per file and kept in memory): `site.css` 11.3 → 9.3 kB,
`tour.css` 7.1 → 6.0 kB, `tour.js` 13.9 → 11.8 kB at the time.

### Field app (commit `a0cd22c`, 1 December 2026)

Measured locally before phase 9: first paint 9.6 s → 4.5 s and 74 KB, after putting the
"Opening…" line in the HTML (it was empty until `app.js` had run) and preloading every
module (`photo.js`, `photo-worker.js`, `minimap.js`, `version.js` and
`/js/map/coastline.js` were found only after `app.js` had downloaded). That record also
said the figures were "confirmed against the preview on AWS". The preview reads slower
than that, because of the real round trip (above): see "Field app" for the figures
measured on 2026-12-01. A separate `field.` subdomain would not load faster: it would be
served by the same servers in Sydney, the closest AWS Region.
