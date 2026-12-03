// Static assets (§16 "Images and caching", "Home loads in two stages"): the site's CSS
// and JS go out brotli-compressed once per file at the best quality, every caching rule
// still holds for them, unversioned ES modules are revalidated so a year-cached importer
// is never paired with an old module, the starting banner photos and the accent
// stylesheet have versioned URLs cached for a year, and no page preloads the body font
// or loads the tour's JavaScript beside the render-blocking CSS, so the CSS has the 3G
// link to itself (docs/PERFORMANCE.md). tests/api/budgets.test.js checks every page's
// whole first load against the 1 MB budget and every static URL for a version.
//
// Set-up: one app (the database is not used). Files are compared byte for byte with
// the copies in public/. raw() collects the decoded body as bytes: supertest undoes the
// compression, so equal bytes prove the compressed stream was valid, while the
// Content-Length header shows how many bytes really went over the wire.
// Why it matters: field staff and many visitors are on slow mobile links, so every
// byte and every avoided re-download counts, but a wrong cache rule would serve an
// old file after a deploy.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { createTestApp } from '../helpers/app.js';

const { request } = await createTestApp();

const onDisk = (rel) => readFileSync(new URL(`../../public/${rel}`, import.meta.url));

// The body as bytes. superagent undoes the Content-Encoding itself, so a body equal to
// the file proves the br (or gzip) stream was valid; Content-Length is the size sent.
const raw = (req) =>
  req.buffer(true).parse((res, done) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

describe('the site’s CSS and JS, brotli at quality 11 (§16)', () => {
  test('br when the browser takes it: same bytes once decoded, smaller than quality 4 would be', async () => {
    for (const rel of ['css/site.css', 'css/tour.css', 'js/map/tour.js', 'js/site/nav.js']) {
      const res = await raw(request.get(`/${rel}?v=test`).set('Accept-Encoding', 'gzip, deflate, br')).expect(200);
      assert.equal(res.headers['content-encoding'], 'br', rel);
      assert.equal(res.headers.vary, 'Accept-Encoding', rel);
      assert.ok(res.body.equals(onDisk(rel)), `${rel} decodes to the file`);
      const quality4 = brotliCompressSync(onDisk(rel), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length;
      assert.ok(Number(res.headers['content-length']) < quality4, `${rel}: ${res.headers['content-length']} bytes sent, quality 4 would send ${quality4}`);
      assert.match(res.headers['content-type'], rel.endsWith('.css') ? /^text\/css/ : /javascript/, rel);
      assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable', `${rel}?v= is cached for a year`);
    }
  });

  test('revalidation answers 304 with the same validator; HEAD sends no body', async () => {
    const first = await request.get('/css/site.css').set('Accept-Encoding', 'br').expect(200);
    assert.match(first.headers.etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    await request.get('/css/site.css').set('Accept-Encoding', 'br').set('If-None-Match', first.headers.etag).expect(304);
    const head = await request.head('/css/site.css').set('Accept-Encoding', 'br').expect(200);
    assert.equal(head.headers['content-encoding'], 'br');
    assert.equal(head.text, undefined);
  });

  test('without br the usual gzip path still serves the file', async () => {
    const res = await raw(request.get('/css/site.css').set('Accept-Encoding', 'gzip')).expect(200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.ok(res.body.equals(onDisk('css/site.css')));
  });

  // The compressed-file handler must not become a path traversal: encoded "../",
  // dotfiles and missing files all answer 404.
  test('only real files under css/ and js/: no dotfiles, no escaping public/, 404 for missing files', async () => {
    await request.get('/js/map/nope.js').set('Accept-Encoding', 'br').expect(404);
    await request.get('/js/%2e%2e/%2e%2e/src/app.js').set('Accept-Encoding', 'br').expect(404);
    await request.get('/js/.hidden.js').set('Accept-Encoding', 'br').expect(404);
    // Fonts and vendor files keep express.static's own handling (already compressed, or loaded late).
    const font = await request.get('/fonts/figtree-400.woff2').set('Accept-Encoding', 'br').expect(200);
    assert.equal(font.headers['content-encoding'], undefined);
  });
});

describe('cache rules (§16: ?v= for a year; unversioned modules revalidate)', () => {
  test('a module imported without ?v= is no-cache, with an ETag to revalidate against', async () => {
    for (const enc of ['br', 'identity']) {
      for (const rel of ['js/map/core.js', 'js/map/coastline.js', 'js/map/canvas.js']) {
        const res = await request.get(`/${rel}`).set('Accept-Encoding', enc).expect(200);
        assert.equal(res.headers['cache-control'], 'no-cache', `${rel} (${enc})`);
        assert.ok(res.headers.etag, `${rel} (${enc}) has an ETag`);
      }
    }
  });

  test('other unversioned files keep five minutes; the field app stays no-cache', async () => {
    assert.equal((await request.get('/css/site.css').expect(200)).headers['cache-control'], 'public, max-age=300');
    assert.equal((await request.get('/field/sw.js').expect(200)).headers['cache-control'], 'no-cache');
  });
});

describe('versioned images and the accent stylesheet (§16)', () => {
  test('a starting banner photo and its WebP copies are linked with ?v= and cached for a year', async () => {
    const page = (await request.get('/about').expect(200)).text;
    const jpeg = /<img src="(\/img\/heroes\/about\.jpg\?v=[0-9a-f]{10})"/.exec(page)?.[1];
    assert.ok(jpeg, 'the photo’s URL carries its version');
    const srcset = /<source type="image\/webp" srcset="([^"]+)" sizes="100vw">/.exec(page)?.[1];
    assert.ok(srcset, 'the WebP copies are offered for the full width');
    const urls = srcset.split(', ').map((c) => c.split(' ')[0]);
    assert.deepEqual(
      urls.map((u) => u.replace(/\?v=[0-9a-f]{10}$/, '')),
      ['/img/heroes/about-640.webp', '/img/heroes/about-960.webp', '/img/heroes/about-1400.webp'],
    );
    for (const url of [jpeg, ...urls]) {
      const res = await request.get(url).expect(200);
      assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable', url);
    }
    // Without ?v= (an old link) the photo keeps the short cache.
    assert.equal((await request.get('/img/heroes/about.jpg').expect(200)).headers['cache-control'], 'public, max-age=300');
  });

  // The accent colour stylesheet is built from a setting, so its version is the hash
  // of its own content: only a request naming the current hash is cached for a year.
  test('/brand.css?v= is cached for a year only while it names the stylesheet being served', async () => {
    const page = (await request.get('/about').expect(200)).text;
    const href = /<link rel="stylesheet" href="(\/brand\.css\?v=[0-9a-f]{10})">/.exec(page)?.[1];
    assert.ok(href, 'the layout links the versioned accent stylesheet');
    const current = await request.get(href).expect(200).expect('Content-Type', /text\/css/);
    assert.equal(current.headers['cache-control'], 'public, max-age=31536000, immutable');
    const { brandCssVersion } = await import('../../src/services/cms.js');
    assert.equal(href, `/brand.css?v=${brandCssVersion(current.text)}`, 'the version is the stylesheet’s own hash');
    // A version that isn't this stylesheet's (another instance still on the old colour,
    // an old link): the short cache, so a colour is never pinned under the wrong name.
    assert.equal((await request.get('/brand.css?v=0000000000').expect(200)).headers['cache-control'], 'public, max-age=60');
    assert.equal((await request.get('/brand.css').expect(200)).headers['cache-control'], 'public, max-age=60');
  });
});

describe('the 3G critical window (§16 "main content visible within 5 s")', () => {
  test('no page preloads the body font', async () => {
    for (const path of ['/', '/about', '/our-work/education', '/this-page-does-not-exist']) {
      const res = await request.get(path);
      assert.doesNotMatch(res.text, /rel="preload"[^>]*\.woff2/, path);
    }
  });

  test('Home loads the tour from boot.js, after the CSS, not tour.js from <head>', async () => {
    const home = (await request.get('/').expect(200)).text;
    assert.match(home, /<script type="module" src="\/js\/map\/boot\.js\?v=[0-9a-f]{10}"><\/script>/);
    assert.doesNotMatch(home, /<script[^>]+\/js\/map\/tour\.js/);
    assert.doesNotMatch(home, /rel="modulepreload"/, 'nothing of the tour is fetched beside the CSS');
    const boot = await request.get('/js/map/boot.js').expect(200);
    assert.match(boot.text, /import\('\.\/tour\.js'\)/);
  });
});
