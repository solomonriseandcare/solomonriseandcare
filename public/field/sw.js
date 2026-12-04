// Field app service worker (§10.11), scope /field/. A module worker so it runs the very
// same sync.js as the page (§10.7: one engine for both).
//
// Caching rules:
//   navigation          cache-first app shell: the app opens in airplane mode
//   shell files         cache-first from srca-field-shell-v{version}
//   /api/*              never touched: network only, because sync.js owns retries
//   photo thumbnails    stale-while-revalidate, at most 400 entries (project photos and
//                       entry thumbnails, warmed by sync.js so project screens show
//                       them offline)
//   map tiles           never touched: another origin, and the provider's terms forbid
//                       storing them (DECISIONS, the satellite map)
//   anything else       the network, as if there were no worker
//
// Updates: a new worker installs its own shell cache and then WAITS. The page shows
// "Update ready, tap to reload" (only while nothing is syncing) and posts
// {type:'skip-waiting'} when tapped. Swapping the shell under a running sync or a
// half-written post could mix old and new modules.
//
// Shell 2.2.4. Every release changes this line with version.js (a test keeps them in
// step): Chromium refused to start an updated module worker whose sw.js was byte for
// byte the same and only an imported module (version.js) had changed (field decision
// 10), so a release never leaves this file as it was.

// Registered by app.js registerServiceWorker (scope /field/, type module). Its whole
// import graph is sw.js -> sync.js -> idb.js and version.js; a test keeps it that small
// (field decision 10), because a page-only module in that graph once stopped an update.
// Note for releases: browsers compare sw.js and every module it imports byte for byte,
// so any change to sync.js, idb.js or version.js (comments included) makes phones
// install a new worker and show "Update ready". Files outside that graph (app.js, the
// screens, field.css) are served cache first, so a phone only fetches them again when a
// new worker installs, which takes a change inside the graph: normally the APP_VERSION
// bump in version.js and the "Shell" line below.
import { APP_VERSION } from './version.js';
import { runSync, SYNC_TAG, THUMB_CACHE } from './sync.js';

// SHELL is the app shell: every file the app needs to start and run offline, fetched
// in one go at install. tests/api/budgets.test.js reads this list and keeps the total
// under 250 KB on the wire (§10.12), so a new file here has a cost on every phone.
const SHELL_CACHE = `srca-field-shell-v${APP_VERSION}`;
const THUMB_MAX = 400;
const SHELL = [
  '/field/',
  '/field/app.js',
  '/field/state.js',
  '/field/screens-projects.js',
  '/field/screens-forms.js',
  '/field/screens-menu.js',
  '/field/entries.js',
  '/field/todo.js',
  '/field/form-rules.js',
  '/field/places.js',
  '/field/prefs.js',
  '/field/icons.js',
  '/field/idb.js',
  '/field/sync.js',
  '/field/photo.js',
  '/field/photo-worker.js',
  '/field/minimap.js',
  '/field/satmap.js',
  '/field/tilemath.js',
  '/field/location.js',
  '/field/ui.js',
  '/field/strings.js',
  '/field/strings.json',
  '/field/version.js',
  '/field/field.css',
  '/field/satmap.css',
  '/field/manifest.webmanifest',
  '/field/icons/icon.svg',
  '/field/icons/icon-192.png',
  '/field/icons/icon-512.png',
  '/field/icons/icon-512-maskable.png',
  '/js/map/coastline.js',
  // The top bar logo: the one-colour white mark of the admin dark bars (final sweep F23).
  '/brand/v1/logo-icon-white.svg',
  // Noto Sans (the brand guide, D12; field app 2.2.0): regular and bold, latin only, so
  // the app looks the same offline. field.css falls back to the system font.
  '/fonts/noto-sans-latin-400.woff2',
  '/fonts/noto-sans-latin-700.woff2',
];
const SHELL_PATHS = new Set(SHELL);

// install: fill the new version's shell cache. If any file fails to download the
// install fails and the old worker stays in charge (addAll is all or nothing).
self.addEventListener('install', (event) => {
  // 'no-cache' revalidates with the server instead of trusting the HTTP cache, so a new
  // version never precaches yesterday's copy; unchanged files cost a 304, not a download.
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'no-cache' })))));
});

// activate: delete the shell caches of older versions. The thumbnail cache is kept
// across versions: it is data, not code.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith('srca-field-shell-v') && n !== SHELL_CACHE).map((n) => caches.delete(n)));
      // The first install takes the open page at once, so it works offline without a
      // reload. Later versions only get here after the person tapped "Update ready".
      await self.clients.claim();
    })(),
  );
});

// Sent by app.js applyUpdate when the person taps "Update ready".
self.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') self.skipWaiting();
});

// Cache first, then the network. ignoreSearch lets a cache-busting query (?v=...) still
// find the precached file. A navigation to any /field/ address is answered with the
// shell page itself (key '/field/'): the hash router in app.js picks the screen.
async function fromShell(request, key = request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(key, { ignoreSearch: true });
  if (hit) return hit;
  return fetch(request);
}

// Keep the thumbnail cache at THUMB_MAX (400) entries, oldest out first.
async function trim(cache) {
  const keys = await cache.keys();
  // Cache keys come back in insertion order, so the oldest go first.
  for (let i = 0; i < keys.length - THUMB_MAX; i += 1) await cache.delete(keys[i]);
}

// Thumbnails: answer from the cache at once when there is a copy and refresh it in the
// background; with no copy, wait for the network. Offline with no copy gives a network
// error, and the image's own error handler shows nothing. These thumbnails can be of
// photos that are not public yet (waiting for review), so the cache is emptied on
// sign-out with the rest of the account's data (sync.js clearCachedData).
async function staleWhileRevalidate(event) {
  const cache = await caches.open(THUMB_CACHE);
  const cached = await cache.match(event.request);
  const refresh = fetch(event.request)
    .then(async (res) => {
      if (res.ok) {
        await cache.delete(event.request); // re-insert so it counts as newest for trim()
        await cache.put(event.request, res.clone());
        await trim(cache);
      }
      return res;
    })
    .catch(() => cached ?? Response.error());
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  return refresh;
}

// Only same-origin GETs are ever answered here. POST and PUT (the outbox) and every
// /api/ request go straight to the network, so the cache can never answer for SRCA.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate' && url.pathname.startsWith('/field/')) {
    event.respondWith(fromShell(request, '/field/'));
  } else if (url.pathname.startsWith('/media/') && url.searchParams.get('size') === 'thumb') {
    event.respondWith(staleWhileRevalidate(event));
  } else if (SHELL_PATHS.has(url.pathname)) {
    event.respondWith(fromShell(request));
  }
});

// Background Sync (§10.7 rule 1): the browser wakes this worker when the phone has a
// connection again, even with the app closed. A failed run rejects so the browser
// schedules its own retry later.
self.addEventListener('sync', (event) => {
  if (event.tag !== SYNC_TAG) return;
  event.waitUntil(
    runSync({ trigger: 'background', ignoreBackoff: true }).then((result) => {
      if (result.status === 'failed') throw new Error('SRCA not reachable; the browser will retry');
    }),
  );
});
