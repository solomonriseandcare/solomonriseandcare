// Static assets (§16 "Images and caching", "Home loads in two stages"): the site's CSS
// and JS go out brotli-compressed once per file at the best quality, every caching rule
// still holds for them, unversioned ES modules are revalidated so a year-cached importer
// is never paired with an old module, and Home leaves the body font's preload out so the
// render-blocking CSS has the 3G link to itself (docs/PERFORMANCE.md).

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

describe('Home’s first load (§16 "main content visible within 5 s")', () => {
  test('Home leaves the body font’s preload out; other pages keep it', async () => {
    const home = await request.get('/').expect(200);
    assert.doesNotMatch(home.text, /rel="preload"[^>]*figtree-400\.woff2/);
    const about = await request.get('/about').expect(200);
    assert.match(about.text, /rel="preload" href="\/fonts\/figtree-400\.woff2"/);
  });
});
