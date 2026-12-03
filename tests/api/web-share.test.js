// "Help for free: share our message" (final polish R41, Julian's call 29): the share
// links and X's count, the footer section on every public page, the share page without
// JavaScript, Open Graph tags on public pages only, the default flyers on a fresh
// database, the Share kit (link on this site only, buttons, flyer save with its audit,
// the out-of-date mark, photos without people only) and the admin-only QR code. Public
// pages without a form still set no cookie and keep their Cache-Control.
//
// Set-up: one app and database for the file, with the CMS registry synced. The share
// link builder (src/services/share-links.js) is tested directly as plain functions;
// everything else goes through real pages. Staff in the Share kit group sign in through
// the real /login and /mfa flow (createUser + signIn). Flyer uploads are real PNGs made
// in memory with pngjs, so the image checks see true pictures. Nothing is ever posted
// to a social network: the buttons are plain links, and the outbound block would stop
// any call anyway.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { parse } from 'node-html-parser';
import { PNG } from 'pngjs';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { request, db, agent } = await createTestApp();
const { ROOT_DIR, default: config } = await import('../../src/config.js');
const { shareLinks, captionOf, hashtagLine, xLength, X_LINK_LENGTH } = await import('../../src/services/share-links.js');
const cms = await import('../../src/services/cms.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');

const html = (res) => parse(res.text, { comment: false });
const origin = config.publicOrigin;

/** A real PNG of the given size (pngjs), so the upload checks see an image. */
function png(width, height) {
  const img = new PNG({ width, height });
  img.data.fill(0x12);
  return PNG.sync.write(img);
}

before(async () => {
  await cms.syncRegistry();
  cms.clearCache();
});

// Pure functions: each platform's share address, encoded; any link that is not a
// path on this site falls back to Home (no open redirect through our share buttons);
// X's length rule (a link always counts 23 characters).
describe('share links and X’s count (unit)', () => {
  test('each platform’s address is built and encoded', () => {
    const l = shareLinks({ origin: 'https://solomonriseandcare.org', link: '/about/impact?x=1&y=2', caption: 'Rise & care: see #SRCA' });
    assert.equal(l.link, 'https://solomonriseandcare.org/about/impact?x=1&y=2');
    assert.equal(l.sharePage, 'https://solomonriseandcare.org/share');
    assert.equal(l.facebook, 'https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fsolomonriseandcare.org%2Fshare');
    assert.equal(l.linkedin, 'https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fsolomonriseandcare.org%2Fshare');
    assert.equal(l.x, 'https://x.com/intent/post?text=Rise%20%26%20care%3A%20see%20%23SRCA&url=https%3A%2F%2Fsolomonriseandcare.org%2Fabout%2Fimpact%3Fx%3D1%26y%3D2');
    assert.equal(l.whatsapp, `https://wa.me/?text=${encodeURIComponent('Rise & care: see #SRCA https://solomonriseandcare.org/about/impact?x=1&y=2')}`);
  });

  test('a link that is not a path on this site falls back to Home', () => {
    for (const link of ['https://evil.example/', '//evil.example/x', 'javascript:alert(1)']) {
      assert.equal(shareLinks({ origin: 'https://s.org', link, caption: '' }).link, 'https://s.org/');
    }
  });

  test('X counts the words, a space and 23 for the link', () => {
    assert.equal(X_LINK_LENGTH, 23);
    assert.equal(xLength('Hello'), 5 + 1 + 23);
    assert.equal(xLength(''), 23);
    assert.equal(xLength('é🙂'), 2 + 1 + 23, 'code points, not UTF-16 units');
    assert.equal(hashtagLine(['SRCA', '#Solomon', '  ']), '#SRCA #Solomon');
    assert.equal(captionOf('Words.', '#A #B'), 'Words. #A #B');
  });
});

// The footer section on every public page must work without JavaScript (plain links
// and the link as text) and add no script of its own beyond its JSON data.
describe('the footer’s share section (every public page)', () => {
  for (const path of ['/', '/about', '/contact', '/share']) {
    test(`${path}: heading, platform buttons as plain links, Copy link and the link as text`, async () => {
      const doc = html(await request.get(path).expect(200));
      const section = doc.querySelector('footer [data-share]');
      assert.ok(section, 'the share section');
      assert.equal(section.querySelector('h2').text.trim(), 'Help for free: share our message');
      const links = section.querySelectorAll('.share__buttons a');
      const byText = new Map(links.map((a) => [a.text.trim(), a]));
      for (const name of ['Facebook', 'WhatsApp', 'Instagram', 'TikTok', 'X']) assert.ok(byText.has(name), `${name} button with its name as text`);
      assert.match(byText.get('Facebook').getAttribute('href'), /^https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?u=/);
      assert.match(byText.get('WhatsApp').getAttribute('href'), /^https:\/\/wa\.me\/\?text=/);
      assert.match(byText.get('X').getAttribute('href'), /^https:\/\/x\.com\/intent\/post\?text=.+&url=/);
      assert.equal(byText.get('Instagram').getAttribute('href'), '/share#instagram');
      assert.equal(byText.get('TikTok').getAttribute('href'), '/share#tiktok');
      for (const a of links.filter((x) => /^https:/.test(x.getAttribute('href')))) {
        assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
      }
      assert.ok(section.querySelector('button[data-share-copy][hidden]'), 'Copy link waits for the Clipboard API');
      assert.equal(section.querySelector('#share-link').getAttribute('value'), `${origin}/`, 'the link as text without JavaScript');
      assert.ok(section.querySelector('template[data-share-template="instagram"]'), 'the Instagram window');
      assert.ok(section.querySelector('template[data-share-template="tiktok"]'), 'the TikTok window');
      assert.doesNotMatch(section.toString(), /<script(?![^>]*type="application\/json")/, 'no script in the section but its data');
    });
  }

  test('LinkedIn: a footer button to its share address, its honest line, its steps on the share page and its Share kit switch (Julian added LinkedIn)', async () => {
    for (const key of ['global.share.linkedin', 'global.share.linkedin_note', 'share.how.linkedin']) assert.ok(cms.isDeclared(key), `${key} is declared`);
    const doc = html(await request.get('/').expect(200));
    const a = doc.querySelectorAll('footer .share__buttons a').find((x) => x.text.trim() === 'LinkedIn');
    assert.ok(a, 'a LinkedIn button in the footer');
    assert.match(a.getAttribute('href'), /^https:\/\/www\.linkedin\.com\/sharing\/share-offsite\/\?url=/);
    // The buttons follow SHARE_PLATFORMS' order: LinkedIn after X.
    const names = doc.querySelectorAll('footer .share__buttons a').map((x) => x.text.trim());
    assert.ok(names.indexOf('LinkedIn') > names.indexOf('X'), names.join(', '));
    const page = html(await request.get('/share').expect(200));
    assert.match(page.toString(), /LinkedIn: press the LinkedIn button/, 'the share page says how to share on LinkedIn');
    // A share_kit row stored before LinkedIn existed still parses, with LinkedIn on.
    const { getSetting, setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
    const kit = await getSetting('share_kit');
    assert.equal(kit.buttons.linkedin, true, 'LinkedIn is on by default');
    const old = { ...kit, buttons: { facebook: true, whatsapp: true, instagram: true, tiktok: true, x: true, copy: true } };
    await db('settings').insert({ key: 'share_kit', value: JSON.stringify(old) }).onConflict('key').merge();
    clearSettingsCache();
    try {
      assert.equal((await getSetting('share_kit')).buttons.linkedin, true, 'an older stored row reads LinkedIn as on');
    } finally {
      await setSetting('share_kit', kit, null);
      clearSettingsCache();
    }
  });

  test('no button text promises a pre-filled post', async () => {
    const doc = html(await request.get('/').expect(200));
    const buttons = doc.querySelectorAll('footer [data-share] .share__buttons > li > *').map((b) => b.text.trim());
    assert.ok(buttons.length >= 6);
    for (const words of buttons) assert.doesNotMatch(words, /post|fill|draft/i, words);
  });

  // Adding the share section must not turn public pages into cookie-setting or
  // uncacheable pages, which would hurt the CDN cache and privacy.
  test('a public page without a form sets no cookie and keeps its Cache-Control', async () => {
    for (const path of ['/', '/about', '/share']) {
      const res = await request.get(path).expect(200);
      assert.equal(res.headers['set-cookie'], undefined, `${path}: no cookie`);
      assert.equal(res.headers['cache-control'], 'no-cache', `${path}: cached as before`);
    }
  });
});

// The share page and the social preview tags. Only public pages carry Open Graph
// tags; staff and sign-in pages never describe themselves to social networks.
describe('the share page and Open Graph tags', () => {
  test('the share page works without JavaScript: flyers, downloads, caption, steps for each app, the link', async () => {
    const doc = html(await request.get('/share').expect(200));
    const main = doc.querySelector('main');
    const flyers = main.querySelectorAll('.share-flyer img').map((i) => i.getAttribute('src'));
    assert.deepEqual(flyers, ['/brand/v1/share-square.png', '/brand/v1/share-tall.png', '/brand/v1/share-link.png']);
    const downloads = main.querySelectorAll('.share-flyer a[download]').map((a) => a.getAttribute('href'));
    assert.deepEqual(downloads, flyers);
    assert.ok(main.querySelector('[data-cms-key="global.share.text"]'));
    for (const id of ['facebook', 'whatsapp', 'x', 'instagram', 'tiktok']) assert.ok(main.querySelector(`li#${id}`), `steps for ${id}`);
    assert.match(main.querySelector('#instagram').text, /doesn’t let websites fill in a post/);
    assert.equal(main.querySelector('#share-page-link').getAttribute('value'), `${origin}/`);
  });

  test('a fresh database: the default flyers exist and are served', async () => {
    for (const f of ['share-square.png', 'share-tall.png', 'share-link.png']) {
      assert.ok(existsSync(join(ROOT_DIR, 'public', 'brand', 'v1', f)), f);
      await request.get(`/brand/v1/${f}`).expect(200).expect('Content-Type', /image\/png/);
    }
  });

  test('every public page has Open Graph and Twitter card tags, absolute on the site’s origin', async () => {
    for (const path of ['/', '/about', '/about/impact', '/contact', '/share', '/privacy']) {
      const doc = html(await request.get(path).expect(200));
      const meta = (sel) => doc.querySelector(`head meta[${sel}]`)?.getAttribute('content') ?? null;
      assert.ok(meta('property="og:title"'), `${path}: og:title`);
      assert.equal(meta('property="og:type"'), 'website');
      assert.equal(meta('property="og:url"'), `${origin}${path}`);
      assert.ok(meta('property="og:image"').startsWith(`${origin}/`), `${path}: og:image on our origin`);
      assert.equal(meta('name="twitter:card"'), 'summary_large_image');
    }
    const share = html(await request.get('/share').expect(200));
    assert.equal(share.querySelector('meta[property="og:image"]').getAttribute('content'), `${origin}/brand/v1/share-link.png`);
  });

  test('CMS text with quotes and markup is escaped in the tags', async () => {
    const block = await db('content_blocks').where({ key: 'share.meta.title' }).first('id', 'published_version_id');
    const [v] = await db('content_versions').insert({ block_id: block.id, version_no: 99, text_value: 'Share "us" <script>x</script>', change_note: 'test' }).returning('id');
    await db('content_blocks').where({ id: block.id }).update({ draft_version_id: v.id, published_version_id: v.id });
    cms.clearCache();
    try {
      const res = await request.get('/share').expect(200);
      assert.doesNotMatch(res.text, /<script>x<\/script>/);
      assert.match(res.text, /og:title" content="Share &#34;us&#34; &lt;script&gt;x&lt;\/script&gt;"|og:title" content="Share &quot;us&quot; &lt;script&gt;x&lt;\/script&gt;"/);
    } finally {
      await db('content_blocks').where({ id: block.id }).update({ draft_version_id: block.published_version_id, published_version_id: block.published_version_id });
      await db('content_versions').where({ id: v.id }).del();
      cms.clearCache();
    }
  });

  test('staff pages and the sign-in pages have none', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    for (const path of ['/admin', '/admin/website']) {
      const res = await a.get(path).redirects(1).expect(200);
      assert.doesNotMatch(res.text, /property="og:|name="twitter:/, `${path}: no social tags`);
    }
    const login = await request.get('/login').expect(200);
    assert.doesNotMatch(login.text, /property="og:/);
  });
});

// The Share kit (Website editor) and the QR code. The link and the QR address must
// be on this site; flyers must be real images within the size limit, may only use
// photos with nobody in them, and a flyer that quotes a figure is marked out of date
// when the figure on the website changes.
describe('Share kit (website.publish) and the QR code (website.view)', () => {
  let a;
  let csrf;
  before(async () => {
    const admin = await createUser({ roles: ['admin'] });
    a = agent();
    ({ csrfToken: csrf } = await signIn(a, admin));
  });

  test('the Share kit shows the share text with X’s count', async () => {
    const doc = html(await a.get('/admin/website?page=share-kit').expect(200));
    const count = doc.querySelector('#share-x-count').text;
    const caption = doc.querySelector('.share-kit__caption').text.trim();
    assert.match(count, new RegExp(`${[...caption].length + 1 + 23} of 280`));
  });

  test('the link to share must be a page on this site (another host is refused, 422)', async () => {
    for (const link of ['https://evil.example/', '//evil.example/', 'javascript:alert(1)', 'http://localhost.evil.example/']) {
      const res = await a.post('/admin/website/share-kit').set('X-CSRF-Token', csrf).set('Accept', 'application/json').send({ link, button_facebook: '1' }).expect(422);
      assert.match(res.body.error.message, /page on this website/);
    }
    await a.post('/admin/website/share-kit').type('form').send({ _csrf: csrf, link: `${origin}/about/impact`, button_facebook: '1', button_whatsapp: '1', button_instagram: '1', button_tiktok: '1', button_x: '1', button_copy: '1' }).expect(303);
    clearSettingsCache();
    const row = await db('settings').where({ key: 'share_kit' }).first('value');
    assert.equal(row.value.link, '/about/impact');
    cms.clearCache();
    const doc = html(await request.get('/contact').expect(200));
    assert.equal(doc.querySelector('#share-link').getAttribute('value'), `${origin}/about/impact`);
    // Buttons switched off leave the footer.
    await a.post('/admin/website/share-kit').type('form').send({ _csrf: csrf, link: '/', button_whatsapp: '1', button_copy: '1' }).expect(303);
    cms.clearCache();
    const after = html(await request.get('/contact').expect(200)).querySelectorAll('footer .share__buttons a').map((x) => x.text.trim());
    assert.deepEqual(after, ['WhatsApp']);
    await a.post('/admin/website/share-kit').type('form').send({ _csrf: csrf, link: '/', button_facebook: '1', button_whatsapp: '1', button_instagram: '1', button_tiktok: '1', button_x: '1', button_linkedin: '1', button_copy: '1' }).expect(303);
    cms.clearCache();
  });

  test('QR: an address on this site only (422 otherwise), for staff only', async () => {
    const ok = await a.get(`/admin/website/share-kit/qr.svg?url=${encodeURIComponent(`${origin}/share`)}`).expect(200);
    assert.match(ok.headers['content-type'], /image\/svg\+xml/);
    assert.match(ok.text ?? ok.body.toString(), /<svg/);
    await a.get('/admin/website/share-kit/qr.svg?url=%2Fabout').expect(200);
    for (const url of ['https://evil.example/', '//evil.example/x', 'javascript:alert(1)']) {
      await a.get(`/admin/website/share-kit/qr.svg?url=${encodeURIComponent(url)}`).expect(422);
    }
    const field = await createUser({ roles: ['field'] });
    const f = agent();
    await signIn(f, field);
    const res = await f.get(`/admin/website/share-kit/qr.svg?url=${encodeURIComponent(`${origin}/`)}`);
    assert.ok([302, 303, 403].includes(res.status), `field account refused (${res.status})`);
    const anon = await request.get(`/admin/website/share-kit/qr.svg?url=${encodeURIComponent(`${origin}/`)}`);
    assert.ok([302, 303, 401, 403].includes(anon.status), `signed out refused (${anon.status})`);
  });

  test('a flyer is saved as a website image, audited, and used by the share page and og:image', async () => {
    const res = await a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrf).set('Accept', 'application/json').field('size', 'link').attach('file', png(1200, 630), 'flyer.png').expect(201);
    const id = res.body.flyer.mediaId;
    const media = await db('media').where({ id }).first('kind', 'people_in_photo', 'review_status', 'alt_text');
    assert.equal(media.kind, 'site_image');
    assert.equal(media.people_in_photo, 'none');
    assert.equal(media.review_status, 'approved');
    assert.match(media.alt_text, /^Flyer with the SRCA logo/);
    assert.ok(await db('audit_log').where({ action: 'share.flyer_save', entity_id: id }).first(), 'share.flyer_save');
    cms.clearCache();
    const share = html(await request.get('/share').expect(200));
    assert.equal(share.querySelector('meta[property="og:image"]').getAttribute('content'), `${origin}/media/${id}?size=full`);
    assert.ok(share.querySelectorAll('.share-flyer img').some((i) => i.getAttribute('src') === `/media/${id}?size=full`));
  });

  test('a non-image, an oversize file or a photo with a person is refused', async () => {
    await a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrf).set('Accept', 'application/json').field('size', 'square').attach('file', Buffer.from('not an image'), 'x.png').expect(422);
    const big = Buffer.concat([png(10, 10), randomBytes(3 * 1024 * 1024)]);
    const tooBig = await a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrf).set('Accept', 'application/json').field('size', 'square').attach('file', big, 'big.png');
    assert.equal(tooBig.status, 413);
    const [person] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'yes', review_status: 'approved', alt_text: 'Children at school' })
      .returning('id');
    const refused = await a
      .post('/admin/website/share-kit/flyers')
      .set('X-CSRF-Token', csrf)
      .set('Accept', 'application/json')
      .field('size', 'square')
      .field('photoId', person.id)
      .attach('file', png(1080, 1080), 'f.png')
      .expect(422);
    assert.equal(refused.body.error.code, 'photo_not_allowed');
    await a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrf).set('Accept', 'application/json').field('size', 'huge').attach('file', png(10, 10), 'f.png').expect(422);
  });

  test('only photos with nobody in them, described, usable and real are offered', async () => {
    const make = async (cols) =>
      (
        await db('media')
          .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'A water tank', ...cols })
          .returning('id')
      )[0].id;
    const ok = await make({});
    const person = await make({ people_in_photo: 'yes' });
    const unknown = await make({ people_in_photo: 'unknown' });
    const noAlt = await make({ alt_text: null });
    const example = await make({ is_example: true });
    const pending = await make({ review_status: 'pending' });
    const doc = html(await a.get('/admin/website?page=share-kit').expect(200));
    const offered = doc.querySelectorAll('input[name="flyer-photo"]').map((i) => i.getAttribute('value'));
    assert.ok(offered.includes(ok), 'a described photo with nobody in it');
    for (const id of [person, unknown, noAlt, example, pending]) assert.ok(!offered.includes(id), `${id} not offered`);
  });

  test('a flyer showing a figure is marked out of date when that figure changes', async () => {
    const { keyFigures } = await import('../../src/routes/public.js');
    const water = (await keyFigures()).find((f) => f.id === 'water');
    await a
      .post('/admin/website/share-kit/flyers')
      .set('X-CSRF-Token', csrf)
      .set('Accept', 'application/json')
      .field('size', 'square')
      .field('figureId', 'water')
      .field('figureValue', water.value)
      .field('asOf', water.asOf ?? '')
      .attach('file', png(1080, 1080), 'f.png')
      .expect(201);
    let doc = html(await a.get('/admin/website?page=share-kit').expect(200));
    assert.equal(doc.querySelector('[data-flyer-size="square"] [data-flyer-stale]'), null, 'current');
    // A figure that no longer matches the website is refused at save time…
    await a.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrf).set('Accept', 'application/json').field('size', 'square').field('figureId', 'water').field('figureValue', '999999').attach('file', png(1080, 1080), 'f.png').expect(422);
    // …and when the figure moves on, the saved flyer is marked.
    const metric = (await db('metric_definitions').where({ key: 'wash_stations_built' }).first('id')) ?? null;
    let metricId = metric?.id;
    if (!metricId) {
      [{ id: metricId }] = await db('metric_definitions').insert({ key: 'wash_stations_built', unit: 'stations', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, approved_at: db.fn.now() }).returning('id');
      const [v] = await db('metric_definition_versions').insert({ metric_definition_id: metricId, version_no: 1, label: 'Wash stations built', definition_text: 'x', dedupe_rule_text: 'y' }).returning('id');
      await db('metric_definitions').where({ id: metricId }).update({ published_version_id: v.id, draft_version_id: v.id });
    }
    await db('metric_definitions').where({ id: metricId }).update({ is_public: true, approved_at: db.fn.now() });
    await db('settings').insert({ key: 'show_example_data', value: JSON.stringify(false) }).onConflict('key').merge();
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const focus = await db('focus_areas').orderBy('id').first('id');
    const province = await db('provinces').orderBy('id').first('id');
    const [p] = await db('projects').insert({ slug: `share-stale-${randomBytes(3).toString('hex')}`, name: 'Stale flyer project', project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Gizo', status: 'active', start_date: '2026-01-05', is_published: true }).returning('id');
    const [u, r] = await db('users').insert([{ email: `f-${randomUUID()}@example.org`, status: 'invited' }, { email: `r-${randomUUID()}@example.org`, status: 'invited' }]).returning('id');
    const reportId = randomUUID();
    await db('field_reports').insert({ id: reportId, project_id: p.id, entry_type: 'business_metrics', submitted_by: u.id, device_created_at: new Date(), visit_date: '2026-06-01', gps_status: 'skipped', status: 'approved', reviewed_by: r.id, reviewed_at: new Date(), client_app_version: 'test' });
    await db('field_metric_values').insert({ report_id: reportId, metric_definition_id: metricId, value: 11 });
    doc = html(await a.get('/admin/website?page=share-kit').expect(200));
    assert.ok(doc.querySelector('[data-flyer-size="square"] [data-flyer-stale]'), 'Out of date, make it again');
  });

  // The person here has View only, so no website.publish: saves are refused with 403.
  test('a Website editor without website.publish cannot save; signed-out visitors cannot reach the Share kit', async () => {
    const viewer = await createUser({ roles: ['viewer'] });
    const v = agent();
    const { csrfToken } = await signIn(v, viewer);
    await v.post('/admin/website/share-kit').set('X-CSRF-Token', csrfToken).send({ link: '/' }).expect(403);
    await v.post('/admin/website/share-kit/flyers').set('X-CSRF-Token', csrfToken).field('size', 'link').attach('file', png(1200, 630), 'f.png').expect(403);
    const anon = await request.get('/admin/website?page=share-kit');
    assert.ok([302, 303, 401, 403].includes(anon.status));
  });
});
