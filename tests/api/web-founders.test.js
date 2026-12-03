// The founder cards as a CMS list (final polish R57, DECISIONS §48's follow-up, call 24).
//
// About draws one card per item of about.founders.items. When the list is first created
// on a database that already has the fixed founder blocks (production), its two items
// take those blocks' published words and photos once, so an edit made on the live site
// is kept; the committed photos (public/img/about) still show where nobody replaced
// them. SRCA adds and removes founders in Website → About.
//
// Set-up: one app and database for the file, with the CMS registry synced (as at
// boot). The About page is fetched anonymously and parsed into simple card objects.
// Editor actions use one admin session (signedInCookie) against the content APIs.
// Two helpers rebuild old states: publishBlock() writes a published version of a
// fixed block, and dropList() removes the founders list so the next syncRegistry()
// behaves like the first boot after the upgrade on production.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');

const LIST = 'about.founders.items';
const about = async () => parse((await request.get('/about').expect(200)).text, { comment: false });
// Each founder card as {name, role, bio, src}; src is null when no photo is drawn.
const cards = (doc) =>
  doc.querySelectorAll('.founder').map((f) => ({
    name: f.querySelector('.founder__name').text.trim(),
    role: f.querySelector('.founder__role').text.trim(),
    bio: f.querySelector('.founder__bio').text.trim(),
    src: f.querySelector('img.founder__photo')?.getAttribute('src') ?? null,
  }));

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

/** Publish a new version of a fixed block, as an editor's publish would. */
async function publishBlock(key, cols) {
  const b = await db('content_blocks').where({ key }).first('id');
  const [{ n }] = await db('content_versions').where({ block_id: b.id }).max({ n: 'version_no' });
  const [v] = await db('content_versions')
    .insert({ block_id: b.id, version_no: n + 1, text_value: null, media_id: null, alt_text: null, decorative: false, href: null, change_note: null, ...cols })
    .returning('id');
  await db('content_blocks').where({ id: b.id }).update({ draft_version_id: v.id, published_version_id: v.id, published_at: db.fn.now() });
}

/** Forget the list, as on a database from before the polish. */
async function dropList() {
  const list = await db('content_lists').where({ key: LIST }).first('id');
  if (!list) return;
  await db('content_blocks').whereLike('key', `${LIST}.%`).update({ draft_version_id: null, published_version_id: null });
  await db('content_versions').whereIn('block_id', db('content_blocks').whereLike('key', `${LIST}.%`).select('id')).del();
  await db('content_blocks').whereLike('key', `${LIST}.%`).del();
  await db('content_list_items').where({ list_id: list.id }).del();
  await db('content_lists').where({ id: list.id }).del();
}

before(async () => {
  await cms.syncRegistry();
});
after(() => cms.clearCache());

describe('first sync on a fresh database', () => {
  test('two cards, Corey and Janis, with the committed photos', async () => {
    cms.clearCache();
    const got = cards(await about());
    assert.deepEqual(
      got.map((c) => c.name),
      ['Corey Lindley', 'Janis Lindley'],
    );
    assert.deepEqual(
      got.map((c) => c.src?.replace(/\?v=[0-9a-f]{10}$/, '')),
      ['/img/about/corey-lindley.jpg', '/img/about/janis-lindley.jpg'],
    );
    const items = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', LIST).pluck('i.status');
    assert.deepEqual(items, ['published', 'published']);
  });
});

describe('upgrade: the list takes the edited fixed blocks once (R57)', () => {
  let photo;
  before(async () => {
    await dropList();
    // Edits made on the live site before the polish.
    await publishBlock('about.founders.corey.name', { text_value: 'Corey A. Lindley' });
    await publishBlock('about.founders.corey.bio', { text_value: '<p>An edited bio for Corey.</p>' });
    await publishBlock('about.founders.janis.role', { text_value: 'Co-founder and treasurer' });
    const [m] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 1000, byte_size: 1234, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'Janis at the office' })
      .returning('id');
    photo = m.id;
    await publishBlock('about.founders.janis.photo', { media_id: photo, alt_text: 'Janis Lindley at the office' });
    await cms.syncRegistry();
    cms.clearCache();
  });

  test('About shows the edited words and photo', async () => {
    const [corey, janis] = cards(await about());
    assert.equal(corey.name, 'Corey A. Lindley');
    assert.equal(corey.bio, 'An edited bio for Corey.');
    assert.equal(corey.role, 'Co-founder');
    assert.match(corey.src, /^\/img\/about\/corey-lindley\.jpg/, 'the untouched photo stays the committed one');
    assert.equal(janis.name, 'Janis Lindley');
    assert.equal(janis.role, 'Co-founder and treasurer');
    assert.equal(janis.src, `/media/${photo}?size=full`, 'the chosen library photo is carried over');
  });

  test('a later boot changes nothing (copied once)', async () => {
    await publishBlock('about.founders.corey.name', { text_value: 'Changed again on the old block' });
    await cms.syncRegistry();
    cms.clearCache();
    const [corey] = cards(await about());
    assert.equal(corey.name, 'Corey A. Lindley');
  });
});

describe('adding and removing a founder in the Website editor', () => {
  let admin;
  before(async () => {
    admin = await session(['admin']);
  });

  test('add a third founder, publish: three cards; remove it, publish: two', async () => {
    const add = await send(admin, 'post', `/api/admin/content-lists/${LIST}/items`, {
      values: { name: 'Pita Founder', role: 'Co-founder', bio: '<p>A third founder.</p>' },
    }).expect(201);
    const id = add.body.item.id;
    await send(admin, 'post', '/api/admin/content/publish', { lists: [LIST] }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { page: 'About' }).expect(200);
    cms.clearCache();
    let got = cards(await about());
    assert.deepEqual(got.map((c) => c.name), ['Corey A. Lindley', 'Janis Lindley', 'Pita Founder']);
    assert.equal(got[2].src, null, 'no photo yet: none is drawn for visitors');

    await send(admin, 'delete', `/api/admin/content-lists/${LIST}/items/${id}`).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { lists: [LIST] }).expect(200);
    cms.clearCache();
    got = cards(await about());
    assert.deepEqual(got.map((c) => c.name), ['Corey A. Lindley', 'Janis Lindley']);
  });
});

// Each kind of image edit writes a new version with no library photo; the card must
// fall back to the committed portrait every time, not draw an empty image.
// The starting items keep their committed portrait through every later edit (review
// finding): an image save, a decorative tick, framing and a Restore all write new
// versions with no library photo, and the card must still draw the portrait.
describe('a starting founder’s committed photo survives edits and Restore (R57)', () => {
  let admin;
  let coreyKey;
  before(async () => {
    await dropList();
    // A database whose old fixed photo blocks still show their illustration.
    for (const who of ['corey', 'janis']) {
      const b = await db('content_blocks').where({ key: `about.founders.${who}.photo` }).first('id');
      const v1 = await db('content_versions').where({ block_id: b.id, version_no: 1 }).first('id');
      await db('content_blocks').where({ id: b.id }).update({ draft_version_id: v1.id, published_version_id: v1.id });
    }
    await cms.syncRegistry();
    cms.clearCache();
    admin = await session(['admin']);
    const items = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', LIST).orderBy('i.sort_order').pluck('i.id');
    coreyKey = `${LIST}.${items[0]}.photo`;
  });

  const coreySrc = async () => {
    cms.clearCache();
    return cards(await about())[0].src?.replace(/\?v=[0-9a-f]{10}$/, '') ?? null;
  };
  const publishAbout = () => send(admin, 'post', '/api/admin/content/publish', { page: 'About' }).expect(200);

  test('a new description, published: the portrait is still drawn', async () => {
    assert.equal(await coreySrc(), '/img/about/corey-lindley.jpg');
    await send(admin, 'put', `/api/admin/content/blocks/${encodeURIComponent(coreyKey)}`, { altText: 'Corey Lindley in Honiara' }).expect(200);
    await publishAbout();
    assert.equal(await coreySrc(), '/img/about/corey-lindley.jpg');
    cms.clearCache();
    const img = (await about()).querySelector('.founder img.founder__photo');
    assert.equal(img.getAttribute('alt'), 'Corey Lindley in Honiara');
  });

  test('ticked decorative, then framed: still drawn', async () => {
    await send(admin, 'put', `/api/admin/content/blocks/${encodeURIComponent(coreyKey)}`, { decorative: true }).expect(200);
    await publishAbout();
    assert.equal(await coreySrc(), '/img/about/corey-lindley.jpg');
    await send(admin, 'put', `/api/admin/content/blocks/${encodeURIComponent(coreyKey)}`, { decorative: false, focalX: 40, focalY: 30 }).expect(200);
    await publishAbout();
    assert.equal(await coreySrc(), '/img/about/corey-lindley.jpg');
  });

  test('Restore of version 1, published: still drawn', async () => {
    const versions = await send(admin, 'get', `/api/admin/content/blocks/${encodeURIComponent(coreyKey)}/versions`).expect(200);
    const v1 = versions.body.versions.find((v) => v.versionNo === 1);
    await send(admin, 'post', `/api/admin/content/blocks/${encodeURIComponent(coreyKey)}/restore/${v1.id}`, {}).expect(200);
    await publishAbout();
    assert.equal(await coreySrc(), '/img/about/corey-lindley.jpg');
  });
});

// The fixed blocks the list replaced keep href null in their code default, as their
// stored version 1 has on production, so a boot does not republish them (review finding).
describe('the old fixed photo blocks are not refreshed by a boot', () => {
  test('their starting version has no href, and a sync writes no content.publish for them', async () => {
    for (const who of ['corey', 'janis']) {
      const row = await db('content_blocks as b').join('content_versions as v', 'v.block_id', 'b.id').where('b.key', `about.founders.${who}.photo`).andWhere('v.version_no', 1).first('v.href');
      assert.equal(row.href, null, `${who}: version 1 has no href`);
    }
    // Production's stored version 1 (written before the polish) has href null.
    const corey = await db('content_blocks').where({ key: 'about.founders.corey.photo' }).first('id');
    await db('content_versions').where({ block_id: corey.id, version_no: 1 }).update({ href: null });
    const before = await db('audit_log').where({ action: 'content.publish', actor_label: 'system' }).count({ n: '*' }).first();
    await cms.syncRegistry();
    const afterSync = await db('audit_log').where({ action: 'content.publish', actor_label: 'system' }).count({ n: '*' }).first();
    assert.equal(Number(afterSync.n), Number(before.n));
  });
});
