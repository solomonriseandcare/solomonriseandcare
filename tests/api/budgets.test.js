// §16 budgets as a regression guard, with no browser (docs/PERFORMANCE.md has the
// browser measurements, scripts/perf-all.mjs):
//   * every public page's first load fits in 1 MB, counted as the compressed bytes
//     (headers included) of the HTML, the render-blocking stylesheets and the fonts
//     they declare, the preloaded fonts, every script and the modules it imports
//     (§16's first stage: Home's boot.js, tour.js, the canvas renderer and coastline),
//     and the images above the fold (the top bar, the banner: at the largest size
//     offered);
//   * the field app's shell, which the service worker precaches on the first visit,
//     fits in 250 KB (§10.12);
//   * images: width and height on every <img>; lazy loading below the fold; list
//     pictures as thumbnails; nothing wider than 1600 px (§16 "Images and caching");
//   * caching: every static file a page links is versioned (?v=, or a folder whose
//     names are pinned) and those URLs are cached for a year; the pages are no-cache;
//   * the admin's stylesheets (final polish, LE C.1 #11 and D12): editor.css and
//     satmap.css only on the screens that use them, admin-components.css and the brand
//     tokens.css on every screen (tokens last), all versioned and cached for a year.
//
// Runs on the demo seed so the pages carry their example projects, photos and pins.

// Why budgets: SRCA's visitors and field staff are often on slow, metered mobile data
// in the Solomon Islands, so page weight is an accessibility issue, not just speed.
// These tests fail as soon as a change pushes a page over budget, long before anyone
// runs the browser measurements.
//
// Set-up: one database with seed-demo.sql. Unlike the other files, the app listens on a
// real local port (127.0.0.1, a random free port) so the test can count compressed
// bytes exactly as they cross the wire; the after() hook closes the server. PAGES is
// built at module load from the routers' own list plus a few pages found by following
// links. A failing budget prints the total and a per-kind breakdown (html, css, font,
// js, image) as a test diagnostic, which points at what grew.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { app } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR } = await import('../../src/config.js');
const { PUBLIC_PAGE_PATHS } = await import('../../src/routes/public.js');
const { syncRegistry } = await import('../../src/services/cms.js');
const { HERO_WIDTHS, heroVariantPath } = await import('../../src/content/pages/_page.js');

// As server.js does at boot: lists get their starting items.
await syncRegistry();

const PAGE_BUDGET = 1_000_000; // §16 "under 1 MB transferred"
const FIELD_BUDGET = 250_000; // §10.12 "at most 250 KB transferred"
const MAX_IMAGE_PX = 1600; // §16 "full size at most 1600 px"
const YEAR = 'public, max-age=31536000, immutable';
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// A real socket rather than supertest, which undoes Content-Encoding before anyone can
// count the bytes that crossed the wire.
const server = app.listen(0);
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.closeAllConnections();
  server.close();
});

/**
 * GET as Chrome would ask (br or gzip). `wire` is the compressed body plus the response
 * headers; `body` the decoded bytes.
 * @param {string} url path, or absolute same-origin URL
 */
function get(url, { cookie } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'accept-encoding': 'br, gzip', connection: 'close', ...(cookie ? { cookie } : {}) };
    const req = http.get(new URL(url, base), { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const enc = res.headers['content-encoding'];
        const body = enc === 'br' ? brotliDecompressSync(raw) : enc === 'gzip' ? gunzipSync(raw) : raw;
        const headerBytes = res.rawHeaders.reduce((n, h) => n + Buffer.byteLength(h) + 2, 'HTTP/1.1 200 OK\r\n'.length);
        resolve({ status: res.statusCode, headers: res.headers, wire: raw.length + headerBytes, body });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

/** Every link on `page` whose address matches `pattern`, in page order. */
async function links(page, pattern) {
  const doc = parse((await get(page)).body.toString());
  return [...new Set(doc.querySelectorAll('a[href]').map((a) => a.getAttribute('href')).filter((h) => pattern.test(h)))];
}

/** The first link on `page` whose address matches `pattern`. */
async function firstLink(page, pattern) {
  const [href] = await links(page, pattern);
  assert.ok(href, `a link matching ${pattern} on ${page}`);
  return href;
}

/**
 * A business page. The Our businesses list redirects to Our impact, and since the
 * project dashboard (DECISIONS §49) a business page is linked only from the map cards,
 * which a script draws, so no server-rendered page links to one. Use the demo seed's
 * business, as the a11y crawl and content-coverage do.
 */
const BUSINESS_PAGE = '/our-businesses/bakery-training-kitchen';

const PAGES = [
  ...PUBLIC_PAGE_PATHS,
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  // An Our work page lists its area's projects (the project board is not on every
  // version of the site).
  await firstLink('/our-work/education', /^\/projects\/[a-z0-9-]+$/),
  BUSINESS_PAGE,
  await firstLink('/get-involved/universities', /^\/get-involved\/universities\/apply\/[a-z0-9-]+$/),
  '/login',
  '/this-page-does-not-exist',
];

// --- Reading a page's first load ---------------------------------------------------

// Only files served by this app are counted; outside URLs would be a CSP violation anyway.
const isLocal = (u) => typeof u === 'string' && u.startsWith('/') && !u.startsWith('//');

/** [{url, width}] from a srcset attribute. */
const candidates = (srcset) =>
  (srcset ?? '')
    .split(',')
    .map((c) => c.trim().split(/\s+/))
    .filter(([url]) => url)
    .map(([url, d]) => ({ url, width: d?.endsWith('w') ? Number(d.slice(0, -1)) : null }));

/** The picture a 1440 px window would fetch for an <img>: the largest copy offered (WebP first). */
function largestCandidate(img) {
  const picture = img.parentNode?.rawTagName === 'picture' ? img.parentNode : null;
  const webp = picture?.querySelectorAll('source').find((s) => s.getAttribute('type') === 'image/webp');
  const offered = candidates(webp?.getAttribute('srcset') ?? img.getAttribute('srcset'));
  if (offered.length) return offered.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0].url;
  return img.getAttribute('src');
}

/** Above the fold: the top bar, or the first section of <main> (a banner, Home's tour). */
function aboveTheFold(el, doc) {
  const first = doc.querySelector('main')?.childNodes.find((n) => n.nodeType === 1 && n.rawTagName === 'section');
  for (let n = el; n; n = n.parentNode) {
    if (n.rawTagName === 'header' && n.classList?.contains('site-top')) return true;
    // The brand above the sign-in card (layouts/bare.ejs) is the first thing on screen.
    if (n.classList?.contains('bare-brand')) return true;
    if (n === first) return true;
  }
  return false;
}

// `import x from '…'`, `import '…'`, `export … from '…'`, and import('…') with a fixed
// address (boot.js starting the tour). Lenis and MapLibre, the after-first-paint stage,
// are added as script elements by tour.js and are not counted.
const STATIC_IMPORT = /\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?['"]([^'"]+)['"]|\bexport\s*(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g;
const LITERAL_IMPORT = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const stripComments = (js) => js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The relative addresses a module imports: statically, or with import('…') when `literal`. */
function importsOf(js, { literal = true } = {}) {
  const code = stripComments(js);
  const found = [...code.matchAll(STATIC_IMPORT)].map((m) => m[1] ?? m[2]);
  if (literal) found.push(...[...code.matchAll(LITERAL_IMPORT)].map((m) => m[1]));
  return found.filter((spec) => spec.startsWith('.') || spec.startsWith('/'));
}

/**
 * Everything a page's first load fetches, by kind, with each file's bytes on the wire.
 * @param {string} page
 */
// Follows the page the way a browser's first visit would: stylesheets and the fonts
// they declare, preloads, every script and the modules it imports (transitively), and
// the images above the fold at their largest size. Each file is counted once.
async function firstLoad(page) {
  const html = await get(page);
  const doc = parse(html.body.toString());
  const seen = new Set();
  const files = [{ kind: 'html', url: page, wire: html.wire }];
  const add = async (kind, url) => {
    const key = new URL(url, base).href;
    if (seen.has(key)) return null;
    seen.add(key);
    const res = await get(url);
    assert.equal(res.status, 200, `${page}: ${url} loads`);
    files.push({ kind, url, wire: res.wire });
    return res;
  };

  for (const link of doc.querySelectorAll('head link[rel~="stylesheet"]')) {
    const href = link.getAttribute('href');
    const res = await add('css', href);
    if (!res) continue;
    // Fonts the stylesheet declares: an upper bound (the browser fetches the ones used).
    for (const face of res.body.toString().match(/@font-face\s*{[^}]*}/g) ?? []) {
      for (const m of face.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) await add('font', new URL(m[1], new URL(href, base)).pathname);
    }
  }
  for (const link of doc.querySelectorAll('link[rel="preload"][as="font"]')) await add('font', link.getAttribute('href'));

  const modules = doc.querySelectorAll('script[src]').map((s) => s.getAttribute('src'));
  while (modules.length) {
    const src = modules.shift();
    const res = await add('js', src);
    if (!res) continue;
    for (const spec of importsOf(res.body.toString())) modules.push(new URL(spec, new URL(src, base)).pathname);
  }

  for (const img of doc.querySelectorAll('img')) {
    if (img.getAttribute('loading') === 'lazy' && !aboveTheFold(img, doc)) continue;
    const url = largestCandidate(img);
    if (isLocal(url)) await add('image', url);
  }
  return { html, doc, files, total: files.reduce((n, f) => n + f.wire, 0) };
}

const kB = (n) => `${(n / 1000).toFixed(1)} kB`;

// --- Budgets -----------------------------------------------------------------------

// One test per page, so a failure names the page.
describe('§16: each public page’s first load is under 1 MB', () => {
  for (const page of PAGES) {
    test(page, async (t) => {
      const { html, files, total } = await firstLoad(page);
      assert.equal(html.status, page === '/this-page-does-not-exist' ? 404 : 200);
      const byKind = {};
      for (const f of files) byKind[f.kind] = (byKind[f.kind] ?? 0) + f.wire;
      t.diagnostic(`${kB(total)} (${Object.entries(byKind).map(([k, n]) => `${k} ${kB(n)}`).join(', ')})`);
      assert.ok(total <= PAGE_BUDGET, `${page}: ${kB(total)} on first load, over the 1 MB budget`);
    });
  }
});

describe('the inquiry form’s script loads after the first paint (LE C.1 #16)', () => {
  test('Contact, Get involved and Donate link forms-boot.js, never forms.js itself; forms-boot imports forms.js', async () => {
    for (const page of ['/contact', '/get-involved', '/get-involved/donate']) {
      const res = await get(page);
      assert.equal(res.status, 200, page);
      const doc = parse(res.body.toString());
      const boot = doc.querySelectorAll('script[src*="/js/site/forms-boot.js"]');
      assert.equal(boot.length, 1, `${page}: one forms-boot.js`);
      assert.match(boot[0].getAttribute('src'), /\/js\/site\/forms-boot\.js\?v=[0-9a-f]+$/, `${page}: versioned`);
      assert.equal(doc.querySelectorAll('script[src*="/js/site/forms.js"]').length, 0, `${page}: forms.js is not in the page`);
    }
    assert.match(readFileSync(path.join(PUBLIC_DIR, 'js/site/forms-boot.js'), 'utf8'), /import\('\.\/forms\.js'\)/);
  });
});

// The list is read from sw.js itself (its SHELL array), so a file added to the precache
// counts against the budget automatically.
describe('§10.12: the field app’s first load is at most 250 KB', () => {
  test('the shell the service worker precaches, and the worker itself', async (t) => {
    const sw = readFileSync(path.join(PUBLIC_DIR, 'field', 'sw.js'), 'utf8');
    const list = /const SHELL = \[([\s\S]*?)\];/.exec(sw)?.[1];
    assert.ok(list, 'sw.js declares its SHELL list');
    const shell = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(shell.includes('/field/') && shell.includes('/field/app.js'), 'the list holds the page and its script');
    let total = 0;
    for (const url of [...shell, '/field/sw.js']) {
      const res = await get(url);
      assert.equal(res.status, 200, `${url} loads`);
      total += res.wire;
    }
    t.diagnostic(`${shell.length + 1} files, ${kB(total)}`);
    assert.ok(total <= FIELD_BUDGET, `the field app's shell is ${kB(total)}, over the 250 KB budget`);
  });
});

// boot.js preloads tour.js's whole import graph in parallel; a module missing from its
// IMPORTS list would only be discovered after tour.js arrived, costing a round trip.
describe('§16 Home’s first stage', () => {
  test('boot.js preloads exactly the modules tour.js imports', () => {
    const read = (rel) => readFileSync(path.join(PUBLIC_DIR, 'js', 'map', rel), 'utf8');
    const graph = new Set();
    const walk = (rel) => {
      for (const spec of importsOf(read(rel), { literal: false })) {
        const name = path.posix.normalize(spec).replace(/^\.\//, '');
        if (!graph.has(name)) {
          graph.add(name);
          walk(name);
        }
      }
    };
    walk('tour.js');
    const listed = /export const IMPORTS = \[([^\]]*)\]/.exec(read('boot.js'))?.[1];
    assert.ok(listed, 'boot.js exports its IMPORTS list');
    const preloaded = [...listed.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual([...preloaded].sort(), [...graph].sort(), 'a module missing from IMPORTS would wait a round trip behind tour.js');
  });
});

// --- Images ------------------------------------------------------------------------

describe('§16 images on every public page', () => {
  for (const page of PAGES) {
    test(page, async () => {
      const doc = parse((await get(page)).body.toString());
      for (const img of doc.querySelectorAll('img')) {
        const what = `${page}: <img src="${img.getAttribute('src')}">`;
        // Explicit size, so nothing moves while it loads.
        assert.ok(Number(img.getAttribute('width')) > 0 && Number(img.getAttribute('height')) > 0, `${what} has width and height`);
        // Never wider than 1600 px, whichever copy is fetched.
        assert.ok(Number(img.getAttribute('width')) <= MAX_IMAGE_PX, `${what} is at most ${MAX_IMAGE_PX} px wide`);
        const picture = img.parentNode?.rawTagName === 'picture' ? img.parentNode : null;
        for (const source of [img, ...(picture?.querySelectorAll('source') ?? [])]) {
          for (const c of candidates(source.getAttribute('srcset'))) assert.ok((c.width ?? 0) <= MAX_IMAGE_PX, `${what}: ${c.url} is at most ${MAX_IMAGE_PX} px`);
        }
        if (aboveTheFold(img, doc)) continue;
        // Below the fold: lazy, and a library photo in a list is its thumbnail.
        assert.equal(img.getAttribute('loading'), 'lazy', `${what} below the fold loads lazily`);
        const src = img.getAttribute('src');
        if (src.startsWith('/media/')) assert.match(src, /[?&]size=thumb\b/, `${what} in a list is a thumbnail`);
      }
    });
  }

  test('the starting banner photos and their WebP copies are at most 1600 px, in the photo’s proportions', () => {
    const dir = path.join(PUBLIC_DIR, 'img', 'heroes');
    const photos = readdirSync(dir).filter((f) => /^[a-z-]+\.jpg$/.test(f));
    assert.ok(photos.length > 0);
    for (const file of photos) {
      const src = `/img/heroes/${file}`;
      const jpeg = imageSize(readFileSync(path.join(dir, file)));
      assert.ok(jpeg.width <= MAX_IMAGE_PX, `${file} is ${jpeg.width} px wide`);
      for (const width of HERO_WIDTHS) {
        const copy = path.join(PUBLIC_DIR, heroVariantPath(src, width));
        const size = imageSize(readFileSync(copy));
        assert.equal(size.width, width, `${path.basename(copy)} is ${width} px wide`);
        assert.ok(Math.abs(size.height - (jpeg.height * width) / jpeg.width) <= 1, `${path.basename(copy)} keeps the photo's proportions (node scripts/make-hero-variants.mjs)`);
      }
    }
  });
});

/**
 * Width and height of a JPEG (its SOFn segment) or a WebP (VP8, VP8L or VP8X chunk).
 * @param {Buffer} buf
 */
function imageSize(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      const marker = buf[i + 1];
      const length = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + length;
    }
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  throw new Error('not a JPEG or WebP');
}

// --- Caching -----------------------------------------------------------------------

// Static files can be cached for a year only because their URLs change when their
// content does (?v= is a content hash, or the folder is versioned). Pages themselves
// are always revalidated, so a deploy reaches visitors at once.
describe('§16 caching: versioned static URLs, cached for a year; pages no-cache', () => {
  // Files whose names are pinned to a version (src/app.js staticCacheControl).
  const PINNED = /^\/(vendor|fonts|brand)\//;
  const checked = new Set();

  for (const page of PAGES) {
    test(page, async () => {
      const res = await get(page);
      // no-cache: revalidated every time. Pages with a form (they carry a per-visitor
      // CSRF token, hardening sweep ACC-4) and the sign-in pages are never kept at all.
      assert.match(res.headers['cache-control'], /^(no-cache|private, no-store)$/, `${page} is never served stale`);
      const doc = parse(res.body.toString());
      const urls = [
        ...doc.querySelectorAll('link[href]').filter((l) => /\b(stylesheet|preload|modulepreload|icon|apple-touch-icon|manifest)\b/.test(l.getAttribute('rel') ?? '')).map((l) => l.getAttribute('href')),
        ...doc.querySelectorAll('script[src]').map((s) => s.getAttribute('src')),
        ...doc.querySelectorAll('img[src]').map((i) => i.getAttribute('src')),
        ...doc.querySelectorAll('img[srcset], source[srcset]').flatMap((s) => candidates(s.getAttribute('srcset')).map((c) => c.url)),
      ].filter((u) => isLocal(u) && !u.startsWith('/media/'));
      assert.ok(urls.length > 0);
      for (const url of urls) {
        const { pathname, searchParams } = new URL(url, base);
        assert.ok(searchParams.has('v') || PINNED.test(pathname), `${page}: ${url} is versioned`);
        if (checked.has(url)) continue;
        checked.add(url);
        const file = await get(url);
        assert.equal(file.status, 200, `${url} loads`);
        assert.equal(file.headers['cache-control'], YEAR, `${url} is cached for a year`);
      }
    });
  }
});

// --- The admin's stylesheets ------------------------------------------------------

describe('the admin links each stylesheet only where it is used, versioned and cached (LE C.1 #11, D12)', () => {
  /** The stylesheet paths an admin screen links, in order (no ?v=). */
  async function sheets(page, cookie) {
    const res = await get(page, { cookie });
    assert.equal(res.status, 200, `${page} opens`);
    const hrefs = parse(res.body.toString())
      .querySelectorAll('head link[rel~="stylesheet"]')
      .map((l) => l.getAttribute('href'));
    for (const href of hrefs) assert.match(href, /\?v=[0-9a-f]{10}$/, `${page}: ${href} is versioned`);
    return hrefs.map((h) => h.split('?')[0]);
  }

  test('editor.css on the Website screens and the project page (its picture framing); satmap.css only with the map', async () => {
    const { cookie } = await signedInCookie(['admin']);
    const { default: db } = await import('../../src/db.js');
    const project = `/admin/projects/${(await db('projects').min('id as id').first()).id}`;
    const expect = {
      '/admin': { editor: false, satmap: false },
      '/admin/inquiries': { editor: false, satmap: false },
      '/admin/team': { editor: false, satmap: false },
      '/admin/website': { editor: true, satmap: false },
      [project]: { editor: true, satmap: true },
    };
    for (const [page, want] of Object.entries(expect)) {
      const list = await sheets(page, cookie);
      assert.equal(list.includes('/css/editor.css'), want.editor, `${page}: editor.css ${want.editor ? 'linked' : 'not linked'}`);
      assert.equal(list.includes('/field/satmap.css'), want.satmap, `${page}: satmap.css ${want.satmap ? 'linked' : 'not linked'}`);
      assert.equal(list[0], '/css/admin.css', `${page}: admin.css first`);
      assert.ok(list.includes('/css/admin-components.css'), `${page}: admin-components.css`);
      assert.equal(list.at(-1), '/css/tokens.css', `${page}: the brand tokens last, so they win`);
    }
  });

  test('the admin stylesheets, as the pages link them (?v=), are cached for a year', async () => {
    const { cookie } = await signedInCookie(['admin']);
    const { default: db } = await import('../../src/db.js');
    const page = `/admin/projects/${(await db('projects').min('id as id').first()).id}`;
    const hrefs = parse((await get(page, { cookie })).body.toString())
      .querySelectorAll('head link[rel~="stylesheet"]')
      .map((l) => l.getAttribute('href'));
    // satmap.css is the field app's file: /field/ is served no-cache for the field app's
    // service worker (src/app.js), so it is only checked as versioned (above).
    assert.ok(hrefs.some((h) => h.startsWith('/field/satmap.css?v=')), `${page} links satmap.css, versioned`);
    for (const name of ['/css/admin-components.css', '/css/tokens.css', '/css/editor.css']) {
      const url = hrefs.find((h) => h.startsWith(`${name}?v=`));
      assert.ok(url, `${page} links ${name}`);
      const res = await get(url);
      assert.equal(res.status, 200, `${url} loads`);
      assert.equal(res.headers['cache-control'], YEAR, `${url} is cached for a year`);
    }
  });
});
