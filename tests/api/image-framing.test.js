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
import { randomBytes, randomUUID } from 'node:crypto';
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

describe('framing is staged like any change (no approval queue)', () => {
  test('an editor’s framing is a draft until published, then live', async () => {
    await send(people.editor, 'put', block(KEY), { focalX: 80, focalY: 20 }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img', 'nothing public before publishing');
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY], dryRun: true }).expect(200);
    assert.match(summary.body.changes[0].after, /framed towards the right, towards the top: 80% across, 20% down/);
    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
    cms.clearCache();
    assert.equal(imgClass((await request.get(PAGE).expect(200)).text), 'page-hero__bg-img cms-framed cms-fx-80 cms-fy-20');
    await send(people.editor, 'put', block(KEY), { focalX: null, focalY: null }).expect(200);
    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY] }).expect(200);
  });
});

describe('the Website editor: which version is shown', () => {
  test('a Draft / Live switch, with Draft on', async () => {
    const res = await send(people.editor, 'get', '/admin/website?page=about').expect(200);
    assert.match(res.text, /role="group" aria-label="Show the page">[\s\S]*?data-editor-view="draft" aria-pressed="true">Draft<\/button>\s*<button[^>]*data-editor-view="live" aria-pressed="false">Live<\/button>/);
    // The frame opens with drafts; the live page is the plain address.
    assert.match(res.text, /<iframe class="web-frame" data-editor-frame[^>]*src="\/about\?edit=1"/);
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

  // Photos & files is gone (brief §2.13); a picture's own framing is set through the
  // library API (the project's cover picker and the Website editor's picture panel).
  test('a picture’s own framing is saved, audited, and a project page uses it everywhere', async () => {
    cms.clearCache();
    const before = await request.get(`/projects/${slug}`).expect(200);
    assert.doesNotMatch(before.text, /cms-framed/, 'nothing framed yet');

    await send(people.editor, 'patch', `/api/admin/media/${mediaId}`, { altText: 'Water tank at the school', focalX: 20, focalY: 30 }).expect(200);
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

  test('empty means the usual framing; viewers can’t reframe', async () => {
    await send(people.viewer, 'patch', `/api/admin/media/${mediaId}`, { focalX: 50, focalY: 50 }).expect(403);
    await send(people.admin, 'patch', `/api/admin/media/${mediaId}`, { focalX: '', focalY: '' }).expect(200);
    assert.deepEqual(Object.values(await db('media').where({ id: mediaId }).first('focal_x', 'focal_y')), [null, null]);
  });
});

// Julian (2026-12-02): "when editing the website and changing photos ... choose what part
// of the photo is shown on the website", in the new Website editor and the project
// screens. Each place keeps its own framing as a draft; Publish puts it live; Activity
// history's Undo brings the earlier framing back; the project screens frame the
// picture itself (media.focal_*), a newly chosen cover and Projects on the website
// included.
describe('framing per place in the new Website editor: draft, Preview, Publish, Undo', () => {
  const HISTORY = 'about.history.photo'; // the round photo beside About's history
  const classOf = (html, key) => new RegExp(`<img[^>]*data-cms-key="${key.replace(/\./g, '\\.')}"[^>]*>`).exec(html)?.[0].match(/class="([^"]*)"/)?.[1] ?? null;
  let pictureId;

  before(async () => {
    const [m] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 1200, height: 800, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'Students by a water tank' })
      .returning('id');
    pictureId = m.id;
  });

  test('the same picture keeps a different framing in each place; each is a draft until published', async () => {
    await send(people.editor, 'put', block(KEY), { mediaId: pictureId, altText: 'Students by a water tank', focalX: 10, focalY: 90 }).expect(200);
    await send(people.editor, 'put', block(HISTORY), { mediaId: pictureId, altText: 'Students by a water tank', focalX: 70, focalY: 20 }).expect(200);
    cms.clearCache();
    let html = (await request.get(PAGE).expect(200)).text;
    assert.doesNotMatch(classOf(html, KEY) ?? '', /cms-framed/, 'the banner is not live yet');
    assert.doesNotMatch(classOf(html, HISTORY) ?? '', /cms-framed/, 'nor the history photo');

    // Preview (the editor's Preview dialog loads ?preview=1) shows both drafts.
    const preview = (await send(people.editor, 'get', `${PAGE}?preview=1&ribbon=0`).expect(200)).text;
    assert.equal(classOf(preview, KEY), 'page-hero__bg-img cms-framed cms-fx-10 cms-fy-90');
    assert.equal(classOf(preview, HISTORY), 'about-story__img cms-framed cms-fx-70 cms-fy-20');

    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [KEY, HISTORY] }).expect(200);
    cms.clearCache();
    html = (await request.get(PAGE).expect(200)).text;
    assert.equal(classOf(html, KEY), 'page-hero__bg-img cms-framed cms-fx-10 cms-fy-90', 'the banner’s own framing');
    assert.equal(classOf(html, HISTORY), 'about-story__img cms-framed cms-fx-70 cms-fy-20', 'the same picture, framed differently here');
    // The picture's own framing is untouched: framing a place frames only that place.
    const m = await db('media').where({ id: pictureId }).first('focal_x', 'focal_y');
    assert.deepEqual([m.focal_x, m.focal_y], [null, null]);
  });

  test('the editor is told the picture’s own framing, for the usual framing and its previews', async () => {
    await send(people.admin, 'patch', `/api/admin/media/${pictureId}`, { focalX: 40, focalY: 60 }).expect(200);
    const { body } = await send(people.editor, 'get', block(HISTORY)).expect(200);
    assert.deepEqual(body.block.current.image.ownFocal, { x: 40, y: 60 });
    assert.deepEqual([body.block.current.focalX, body.block.current.focalY], [70, 20], 'this place’s own framing still wins');
    const illustration = await send(people.editor, 'get', block('about.founders.corey.photo')).expect(200);
    assert.equal(illustration.body.block.current.image.ownFocal, null, 'an illustration has none');
    await send(people.admin, 'patch', `/api/admin/media/${pictureId}`, { focalX: '', focalY: '' }).expect(200);
  });

  test('Undo in Activity history brings the earlier framing back to the website', async () => {
    // A second framing for the history photo, published.
    await send(people.editor, 'put', block(HISTORY), { focalX: 25, focalY: 75 }).expect(200);
    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [HISTORY] }).expect(200);
    cms.clearCache();
    assert.equal(classOf((await request.get(PAGE).expect(200)).text, HISTORY), 'about-story__img cms-framed cms-fx-25 cms-fy-75');

    const row = await db('content_blocks').where({ key: HISTORY }).first('id');
    const change = await db('audit_log').where({ action: 'content.publish', entity_type: 'content_block', entity_id: String(row.id) }).orderBy('id', 'desc').first('id', 'before', 'after');
    assert.deepEqual([change.before.focalX, change.before.focalY, change.after.focalX, change.after.focalY], [70, 20, 25, 75], 'the publish records the framing before and after');
    // Its Activity entry says the framing on each side: the picture itself is the same.
    // Activity history (and its Undo) is admins' since R23.
    await send(people.editor, 'get', `/admin/activity/${change.id}`).expect(403);
    const entry = (await send(people.admin, 'get', `/admin/activity/${change.id}`).expect(200)).text;
    const said = entry.slice(entry.indexOf('data-detail="website"'));
    assert.match(said, /Before[\s\S]*Framing: towards the right, towards the top: 70% across, 20% down[\s\S]*After[\s\S]*Framing: towards the left, towards the bottom: 25% across, 75% down/);

    // The Activity screen's Undo button (POST /admin/activity/:id/undo).
    const res = await request.post(`/admin/activity/${change.id}/undo`).set('Cookie', people.admin.cookie).type('form').send({ _csrf: people.admin.csrf }).expect(303);
    assert.match(res.headers.location, new RegExp(`/admin/activity\\?entry=${change.id}#entry`));
    assert.ok(await db('audit_log').where({ action: 'content.undo' }).whereRaw("after->>'undoneAuditId' = ?", [String(change.id)]).first('id'), 'the undo is recorded');
    cms.clearCache();
    assert.equal(classOf((await request.get(PAGE).expect(200)).text, HISTORY), 'about-story__img cms-framed cms-fx-70 cms-fy-20', 'the earlier framing is live again');
    const now = await send(people.editor, 'get', block(HISTORY)).expect(200);
    assert.deepEqual([now.body.block.current.focalX, now.body.block.current.focalY, now.body.block.hasDraft], [70, 20, false]);
  });

  test('back to the illustrations and the usual framing (for the tests after these)', async () => {
    for (const key of [KEY, HISTORY]) await send(people.admin, 'put', block(key), { mediaId: null, focalX: null, focalY: null, altText: key === KEY ? '' : 'Corey and Janis Lindley, SRCA’s founders, in the Solomon Islands.' }).expect(200);
    await send(people.admin, 'post', '/api/admin/content/publish', { keys: [KEY, HISTORY] }).expect(200);
    cms.clearCache();
    const html = (await request.get(PAGE).expect(200)).text;
    assert.equal(classOf(html, KEY), 'page-hero__bg-img');
    assert.equal(classOf(html, HISTORY), 'about-story__img');
  });
});

describe('Projects on the website: the picture each project’s cards show', () => {
  let project;
  let picture;
  const post = (who, body) => request.post('/admin/website/projects').set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...body });
  const row = (p, extra = {}) => ({
    [`rows[${p.id}][present]`]: '1',
    [`rows[${p.id}][updatedAt]`]: new Date(p.updatedAt).toISOString(),
    [`rows[${p.id}][cardText]`]: p.cardText,
    ...(p.showOnWebsite ? { [`rows[${p.id}][show]`]: '1' } : {}),
    ...(p.onMap ? { [`rows[${p.id}][map]`]: '1' } : {}),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [`rows[${p.id}][${k}]`, v])),
  });
  const listed = async () => {
    const { listWebsiteProjects } = await import('../../src/services/project-website.js');
    return (await listWebsiteProjects()).find((x) => x.id === project.id);
  };

  before(async () => {
    const [m] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 1600, height: 900, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'A new classroom' })
      .returning('id');
    picture = m.id;
    const slug = `cards-${randomBytes(3).toString('hex')}`;
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const focus = await db('focus_areas').orderBy('id').first('id');
    const province = await db('provinces').orderBy('id').first('id');
    const [p] = await db('projects')
      .insert({ slug, name: `Cards ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Gizo area', status: 'active', start_date: '2026-01-05', is_published: true })
      .returning(['id', 'slug']);
    const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: 'A classroom.', cover_media_id: picture }).returning('id');
    await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
    project = { id: Number(p.id), slug: p.slug };
  });

  test('the screen carries the picture and its framing; Save frames it, audited, live at once', async () => {
    let p = await listed();
    assert.equal(p.thumbMediaId, picture);
    assert.equal(p.thumbIsCover, true);
    assert.equal(p.thumbFocal, null);
    const screen = (await send(people.editor, 'get', '/admin/website?page=projects').expect(200)).text;
    assert.match(screen, new RegExp(`name="rows\\[${p.id}\\]\\[framingFor\\]" value="${picture}"`));
    // D4: the no-JS link into the project's Website section is for people who may open
    // Projects; a Website editor frames the picture here with the script.
    assert.doesNotMatch(screen, new RegExp(`<a class="web-projects__frame" href="/admin/projects/`), 'no link into Projects for a Website editor');
    const adminScreen = (await send(people.admin, 'get', '/admin/website?page=projects').expect(200)).text;
    assert.match(adminScreen, new RegExp(`<a class="web-projects__frame" href="/admin/projects/${p.id}#website" data-frame-picture`), 'without JavaScript, the project’s Website section');

    await post(people.editor, row(p, { framingFor: picture, focalX: '15', focalY: '85' })).expect(303);
    const m = await db('media').where({ id: picture }).first('focal_x', 'focal_y');
    assert.deepEqual([m.focal_x, m.focal_y], [15, 85]);
    assert.ok(await db('audit_log').where({ action: 'media.update', entity_id: picture }).whereRaw("reason = 'Framing set in Projects on the website'").first('id'), 'recorded in Activity history');
    p = await listed();
    assert.deepEqual(p.thumbFocal, { x: 15, y: 85 });
    // No wait for the content cache: the public pages show it at once.
    const page = (await request.get(`/projects/${project.slug}`).expect(200)).text;
    assert.match(page, /<img class="page-hero__bg-img cms-framed cms-fx-15 cms-fy-85" src="\/media\/[^"]+\?size=full"/, 'its banner');
  });

  test('empty is the usual framing; a picture changed since is left alone; bad numbers are refused', async () => {
    let p = await listed();
    // Another picture than the one the screen showed: ignored.
    await post(people.editor, row(p, { framingFor: randomUUID(), focalX: '50', focalY: '50' })).expect(303);
    assert.deepEqual(Object.values(await db('media').where({ id: picture }).first('focal_x', 'focal_y')), [15, 85]);
    const bad = await post(people.editor, row(p, { framingFor: picture, focalX: '150', focalY: '20' })).expect(422);
    assert.match(bad.text, /Use whole numbers from 0 to 100 for the framing/);
    assert.deepEqual(Object.values(await db('media').where({ id: picture }).first('focal_x', 'focal_y')), [15, 85], 'nothing saved');
    p = await listed();
    await post(people.editor, row(p, { framingFor: picture, focalX: '', focalY: '' })).expect(303);
    assert.deepEqual(Object.values(await db('media').where({ id: picture }).first('focal_x', 'focal_y')), [null, null]);
    // Viewers can't (the whole form needs website.publish).
    await post(people.viewer, row(p, { framingFor: picture, focalX: '20', focalY: '20' })).expect(403);
  });
});

// Final polish R57 (web-requests 5): the founders are a CMS list now, so the list's photo
// keys (about.founders.items.<id>.photo) frame as portraits, like the fixed blocks did.
test('a founder list item’s photo frames as a portrait, like the fixed founder blocks', async () => {
  const { shapesForKey, SHAPES } = await import('../../public/js/admin/framing.js');
  assert.equal(shapesForKey('about.founders.items.7.photo'), SHAPES.portrait);
  assert.equal(shapesForKey('about.founders.corey.photo'), SHAPES.portrait);
  assert.equal(shapesForKey('board.members.items.7.photo'), SHAPES.circle, 'other people lists keep the small circle');
});
