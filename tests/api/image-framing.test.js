// Image framing (DECISIONS §62): editors move a picture within its frame so the
// important part stays in view where a card or banner crops it. The point is saved on
// the image block's version (content_versions.focal_x / focal_y), so it is a draft
// until published, goes through approval like any change, keeps its history, and the
// public page draws it as classes (the CSP allows no style attribute). A picture never
// framed keeps its placement's own default.
//
// Also: the editor and review screens that show it (Edit visually's Draft / Live switch,
// the approval comparison).

import { test, describe, before, after } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');

const KEY = 'about.hero.image'; // the About banner, the registry's illustration by default
const PAGE = '/about';
const block = (key) => `/api/admin/content/blocks/${encodeURIComponent(key)}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const send = (who, method, url, body) => {
  const r = request[method](url).set('Cookie', who.cookie);
  if (method !== 'get') r.set('X-CSRF-Token', who.csrf);
  return body === undefined ? r : r.send(body);
};
/** The class attribute of the block's <img> on a page. */
const imgClass = (html) => new RegExp(`<img[^>]*data-cms-key="${KEY.replace(/\./g, '\\.')}"[^>]*>`).exec(html)?.[0].match(/class="([^"]*)"/)?.[1] ?? null;

const people = {};
before(async () => {
  await cms.syncRegistry();
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
});
after(() => cms.clearCache());

describe('framing is saved with the image, as a draft, and published like any change', () => {
  test('a picture never framed keeps its default: no framing classes', async () => {
    const res = await request.get(PAGE).expect(200);
    assert.equal(imgClass(res.text), 'page-hero__bg-img');
    assert.doesNotMatch(res.text, /cms-framed/);
  });

  test('framing the illustration needs no new picture; visitors see it only once published', async () => {
    const saved = await send(people.editor, 'put', block(KEY), { focalX: 30, focalY: 70 }).expect(200);
    assert.equal(saved.body.block.current.focalX, 30);
    assert.equal(saved.body.block.current.focalY, 70);
    assert.equal(saved.body.block.current.mediaId, null, 'still the registry illustration');
    assert.equal(saved.body.block.hasDraft, true);
    assert.equal(saved.body.block.live?.focalX ?? null, null, 'the live version is unchanged');

    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img', 'not on the public page yet');
    const preview = await send(people.editor, 'get', `${PAGE}?preview=1`).expect(200);
    assert.equal(imgClass(preview.text), 'page-hero__bg-img cms-framed cms-fx-30 cms-fy-70', 'the preview shows the draft framing');

    // The publish summary says what changed, though the picture did not.
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY], dryRun: true }).expect(200);
    const change = summary.body.changes.find((c) => c.key === KEY);
    assert.match(change.after, /framed towards the left, towards the bottom: 30% across, 70% down/);
    assert.doesNotMatch(change.before, /framed/);

    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img cms-framed cms-fx-30 cms-fy-70');
    // Both the stylesheet rule and the two classes exist.
    const css = (await request.get('/css/site.css').expect(200)).text;
    assert.match(css, /\.cms-framed\[class\] \{\s*object-position: var\(--cms-fx, 50%\) var\(--cms-fy, 50%\) !important;/);
    assert.match(css, /\.cms-fx-30\{--cms-fx:30%\}/);
    assert.match(css, /\.cms-fy-70\{--cms-fy:70%\}/);
  });

  test('earlier versions keep their framing; Restore brings back the usual framing', async () => {
    const { body } = await send(people.editor, 'get', `${block(KEY)}/versions`).expect(200);
    const live = body.versions.find((v) => v.isLive);
    assert.deepEqual([live.focalX, live.focalY], [30, 70]);
    const before = body.versions.find((v) => v.focalX == null);
    assert.ok(before, 'the version before framing is kept');
    await send(people.editor, 'post', `${block(KEY)}/restore/${before.id}`, {}).expect(200);
    const now = await send(people.editor, 'get', block(KEY)).expect(200);
    assert.equal(now.body.block.current.focalX, null);
    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img');
  });

  test('values are checked: whole numbers 0–100, both or neither; viewers can’t frame', async () => {
    await send(people.editor, 'put', block(KEY), { focalX: 101, focalY: 50 }).expect(400);
    await send(people.editor, 'put', block(KEY), { focalX: 12.5, focalY: 50 }).expect(400);
    // One coordinate alone is a point on the centre line of the other.
    const one = await send(people.editor, 'put', block(KEY), { focalX: 20 }).expect(200);
    assert.deepEqual([one.body.block.current.focalX, one.body.block.current.focalY], [20, 50]);
    await send(people.editor, 'post', `${block(KEY)}/discard`, {}).expect(200);
    await send(people.viewer, 'put', block(KEY), { focalX: 40, focalY: 40 }).expect(403);
    // The database refuses a half-set point too.
    const row = await db('content_blocks').where({ key: KEY }).first('id');
    await assert.rejects(db('content_versions').insert({ block_id: row.id, version_no: 9999, focal_x: 10 }), /content_versions_focal_pair_check/);
  });

  test('framing only belongs on images', async () => {
    const text = (await db('content_blocks').where({ block_type: 'text', page: 'About' }).first('key')).key;
    const res = await send(people.editor, 'put', block(text), { focalX: 10, focalY: 10 }).expect(200);
    assert.equal(res.body.block.current.focalX ?? null, null);
    await send(people.editor, 'post', `${block(text)}/discard`, {}).expect(200);
  });
});

describe('approval: the admin sees framing in the comparison', () => {
  test('an editor’s framing waits for approval; the review shows it and the page side by side', async () => {
    await setSetting('require_publish_approval', true, null);
    clearSettingsCache();
    try {
      await send(people.editor, 'put', block(KEY), { focalX: 80, focalY: 20 }).expect(200);
      const sent = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
      assert.equal(sent.body.sentForApproval, 1);
      cms.clearCache();
      assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img', 'nothing public before approval');

      const review = await send(people.admin, 'get', '/admin/website/review?page=About').expect(200);
      assert.match(review.text, /data-review-compare data-changed-keys="\[&#34;about\.hero\.image&#34;\]"|data-review-compare data-changed-keys="\[&quot;about\.hero\.image&quot;\]"/);
      assert.match(review.text, /<span class="badge badge--ok">Live<\/span> What visitors see now/);
      assert.match(review.text, /<span class="badge badge--waiting">Draft<\/span> After you approve/);
      assert.match(review.text, /data-compare-view="both"[\s\S]*data-compare-view="live"[\s\S]*data-compare-view="draft"/);
      assert.match(review.text, /data-compare-width="phone"/);
      assert.match(review.text, /data-compare-show="about\.hero\.image" hidden>Show on the page/);
      assert.match(review.text, /Framing: the usual \(not adjusted\)/, 'live');
      assert.match(review.text, /Framing: towards the right, towards the top: 80% across, 20% down/, 'draft');
      assert.match(review.text, /<script type="module" src="\/js\/admin\/review-compare\.js\?v=[0-9a-f]+"><\/script>/);

      const page = await request.post('/admin/website/review/approve').set('Cookie', people.admin.cookie).type('form').send({ _csrf: people.admin.csrf, page: 'About', keys: KEY }).expect(303);
      assert.equal(page.headers.location, '/admin/website/review');
      cms.clearCache();
      assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img cms-framed cms-fx-80 cms-fy-20');
    } finally {
      await setSetting('require_publish_approval', false, null);
      clearSettingsCache();
    }
  });
});

describe('Edit visually: which version is shown', () => {
  test('a Draft / Live switch, with Draft on and said above the page', async () => {
    const res = await send(people.editor, 'get', '/admin/website/edit?page=About').expect(200);
    assert.match(res.text, /role="group" aria-label="Show the page">[\s\S]*?data-editor-view="draft" aria-pressed="true">Draft<\/button>\s*<button[^>]*data-editor-view="live" aria-pressed="false">Live<\/button>/);
    assert.match(res.text, /data-editor-showing aria-live="polite"><span class="badge badge--waiting">Draft<\/span> With your saved changes\./);
    // The frame opens with drafts; the live page is the plain address.
    assert.match(res.text, /<iframe class="site-editor__frame" data-editor-frame[^>]*src="\/about\?edit=1"/);
  });
});

// "Make it so you can frame all pictures": a picture's own framing (media.focal_x /
// focal_y), set in Photos & files, is used wherever the picture appears outside a
// website image block (project banners, cards and photo grids, business pages, partner
// logos, Donate choices, the map tour), and inside a block that has no framing of its
// own. A block's own framing still wins in that one place.
describe('every picture: its own framing from Photos & files', () => {
  let mediaId;
  let slug;

  before(async () => {
    const [m] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 1600, height: 900, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'Water tank at the school' })
      .returning('id');
    mediaId = m.id;
    slug = `framing-${randomBytes(3).toString('hex')}`;
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const focus = await db('focus_areas').orderBy('id').first('id');
    const province = await db('provinces').orderBy('id').first('id');
    const [p] = await db('projects')
      .insert({ slug, name: `Framing ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Auki area', status: 'active', start_date: '2026-01-05', is_published: true })
      .returning('id');
    const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: 'A tank.', cover_media_id: mediaId }).returning('id');
    await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  });

  const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...body });

  test('Photos & files saves a picture’s framing, and a project page uses it everywhere', async () => {
    cms.clearCache();
    const before = await request.get(`/projects/${slug}`).expect(200);
    assert.doesNotMatch(before.text, /cms-framed/, 'nothing framed yet');

    const detail = await send(people.editor, 'get', `/admin/media/${mediaId}`).expect(200);
    assert.match(detail.text, /<legend class="fieldset__legend">Framing<\/legend>/);
    assert.match(detail.text, /name="focalX" type="number" min="0" max="100"/);
    const updatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(detail.text)[1];
    await form(people.editor, `/admin/media/${mediaId}`, { expectedUpdatedAt: updatedAt, altText: 'Water tank at the school', focalX: '20', focalY: '30' }).expect(303);
    const row = await db('media').where({ id: mediaId }).first('focal_x', 'focal_y');
    assert.deepEqual([row.focal_x, row.focal_y], [20, 30]);
    assert.ok(await db('audit_log').where({ action: 'media.update', entity_id: String(mediaId) }).whereRaw("after->>'focal_x' = '20'").first(), 'recorded in Activity history');

    cms.clearCache();
    const page = (await request.get(`/projects/${slug}`).expect(200)).text;
    assert.match(page, /<img class="page-hero__bg-img cms-framed cms-fx-20 cms-fy-30" src="\/media\/[^"]+\?size=full"/, 'the banner');
    assert.match(page, new RegExp(`<img class="cms-framed cms-fx-20 cms-fy-30" src="/media/${mediaId}\\?size=thumb"`), 'the photo grid');
  });

  test('a website image block uses the picture’s framing unless it has its own', async () => {
    await send(people.admin, 'put', block(KEY), { mediaId, focalX: null, focalY: null, altText: 'Water tank' }).expect(200);
    await send(people.admin, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img cms-framed cms-fx-20 cms-fy-30', 'the picture’s own framing');
    await send(people.admin, 'put', block(KEY), { focalX: 90, focalY: 10 }).expect(200);
    await send(people.admin, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img cms-framed cms-fx-90 cms-fy-10', 'this place’s own framing wins');
    // Back to the illustration for the tests after this one.
    await send(people.admin, 'put', block(KEY), { mediaId: null, focalX: null, focalY: null, altText: '' }).expect(200);
    await send(people.admin, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
  });

  test('the map tour’s cards get the framing through the pins API', async () => {
    const { toFeature } = await import('../../src/services/pins.js');
    const feature = toFeature({ id: 1, lon: 160, lat: -9, title: 't', area: 'a', text: 'x', focus: { key: 'edu', name: 'Education' }, span: 330, art: 'tank', photo: { id: mediaId, width: 10, height: 10, focus: [20, 30] }, metric: null, order: 1, projectUrl: '/p', project: { slug: 'p' }, updatedAt: new Date(), isExample: false });
    assert.deepEqual(feature.properties.photoFocus, [20, 30]);
    const { clean } = await import('../../public/js/map/core.js');
    const { artHTML } = await import('../../public/js/map/art.js');
    const html = artHTML(clean('1', { photo: mediaId, consent: true, photoFocus: [20, 30], art: 'tank' }));
    assert.match(html, /^<img class="cms-framed cms-fx-20 cms-fy-30" src="\/media\//);
  });

  test('while approval is required, only an admin reframes a picture the website shows; empty means the usual framing', async () => {
    await setSetting('require_publish_approval', true, null);
    clearSettingsCache();
    try {
      const detail = await send(people.editor, 'get', `/admin/media/${mediaId}`).expect(200);
      const updatedAt = /name="expectedUpdatedAt" value="([^"]+)"/.exec(detail.text)[1];
      const refused = await form(people.editor, `/admin/media/${mediaId}`, { expectedUpdatedAt: updatedAt, focalX: '50', focalY: '50' }).expect(422);
      assert.match(refused.text, /only an admin can change its framing/);
      assert.deepEqual(Object.values(await db('media').where({ id: mediaId }).first('focal_x', 'focal_y')), [20, 30], 'unchanged');
      await form(people.admin, `/admin/media/${mediaId}`, { expectedUpdatedAt: updatedAt, framing: 'usual', focalX: '', focalY: '' }).expect(303);
      assert.deepEqual(Object.values(await db('media').where({ id: mediaId }).first('focal_x', 'focal_y')), [null, null]);
    } finally {
      await setSetting('require_publish_approval', false, null);
      clearSettingsCache();
    }
  });
});
