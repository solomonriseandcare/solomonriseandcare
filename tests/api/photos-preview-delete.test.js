// Photos in the admin (DECISIONS §163, Julian 2026-12-04): the three things he found.
//
//   1. "When viewing photos in the data tab, you can't preview the photos just see the
//      file name": Data → Tables → Photos and files shows each picture as a thumbnail
//      that opens full size; a column pointing at a photo shows it beside its link;
//      a PDF gets a link; a removed file is marked Removed. The pictures come from
//      GET /media/:id, so its rules still decide who sees them.
//   2. "Deleting pictures doesn't work": the confirmation page says, before Delete is
//      pressed, why a file can't go (each place that still shows it, linked to where it
//      is changed and marked live or unpublished; a University board file; already
//      removed) and then offers no Delete button; a field app help picture, which the
//      library's delete never found (the POST answered 404 "Page not found"), is removed.
//   3. The Website editor's picture places: a picture can be taken out of the draft
//      (mediaId null, so Publish shows none) and an unpublished picture change can be
//      thrown away (discard), back to what is live; a place marked required can't be
//      published empty; a founder card that started with a committed portrait has that
//      portrait as its own picture ("Use the original picture", no Remove), so the editor
//      and the page agree. Removing a help picture takes it off Team → Field app help.
//
// Set-up: this file's own database (schema and reference seed, no demo data), the CMS
// registry synced, an admin session from signedInCookie (with a fresh sign-in code, as
// the Data screen needs). Pictures are inserted straight into media and media_blobs;
// the website changes go through the real content API. The network is blocked by
// scripts/offline.mjs.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');

const HERO = 'home.hero.image';
const block = (key) => `/api/admin/content/blocks/${encodeURIComponent(key)}`;
const decode = (html) => html.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const sha = () => createHash('sha256').update(randomBytes(16)).digest('hex');

let admin;
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const get = (who, url) => request.get(url).set('Cookie', who.cookie);
const send = (who, method, url, body) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).send(body);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...body });

/** A picture or PDF in the library, ready to show on the website unless told otherwise. */
async function insertMedia(row = {}) {
  const [m] = await db('media')
    .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 1000, sha256: sha(), review_status: 'approved', people_in_photo: 'none', alt_text: 'A water tank', uploaded_by: admin.id, ...row })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data: row.mime_type === 'application/pdf' ? Buffer.from('%PDF-1.4\n%%EOF\n') : randomBytes(40), thumb: row.mime_type === 'application/pdf' ? null : randomBytes(20) });
  return m.id;
}
const deletedAt = async (id) => (await db('media').where({ id }).first('deleted_at')).deleted_at;

before(async () => {
  await cms.syncRegistry();
  admin = await session(['admin']);
});
after(() => cms.clearCache());

describe('Data → Photos and files shows the pictures (§163, item 1)', () => {
  test('the list has a Picture column: a thumbnail that opens full size; a PDF is a link; a removed file says Removed', async () => {
    const photo = await insertMedia({ alt_text: 'Preview test photo' });
    const pdf = await insertMedia({ kind: 'document', mime_type: 'application/pdf', width: null, height: null, alt_text: 'Preview test report' });
    const gone = await insertMedia({ alt_text: 'Preview test removed', deleted_at: new Date() });
    const html = (await get(admin, '/admin/data/media').expect(200)).text;
    assert.match(html, /<th scope="col">Picture<\/th>/);
    assert.match(html, new RegExp(`<a class="data-thumb__link" href="/media/${photo}\\?size=full" target="_blank" rel="noopener"><img class="data-thumb__img" src="/media/${photo}\\?size=thumb" alt="" width="72" height="72" loading="lazy"`));
    assert.match(decode(html), /See Preview test photo · Website image full size \(opens in a new tab\)/);
    // A PDF is never put in an <img>: a link that downloads it instead.
    assert.doesNotMatch(html, new RegExp(`src="/media/${pdf}`));
    assert.match(html, new RegExp(`<a class="data-thumb__file" href="/media/${pdf}\\?size=full">PDF`));
    // A removed file is still listed for the record, and says so beside its picture.
    const removedCell = html.slice(html.indexOf(`src="/media/${gone}?size=thumb"`));
    assert.match(removedCell.slice(0, 600), /badge badge--off data-thumb__removed">Removed</);
  });

  test('a photo’s own page shows it large with “See it full size”; a row pointing at a photo shows it beside the link', async () => {
    const photo = await insertMedia({ kind: 'field_photo', people_in_photo: 'yes', alt_text: 'Linked photo' });
    const page = (await get(admin, `/admin/data/media/${photo}`).expect(200)).text;
    assert.match(page, /<h2 id="data-preview-title">Picture<\/h2>/);
    assert.match(page, new RegExp(`data-thumb--large[\\s\\S]*src="/media/${photo}\\?size=thumb"`));
    assert.match(page, new RegExp(`<a href="/media/${photo}\\?size=full" target="_blank" rel="noopener">See it full size`));

    // A consent link (media_consents) points at the photo: its list and its page show it.
    const [c] = await db('consent_records')
      .insert({ consenter_name: 'Test Person', relationship: 'self', subject_kind: 'adult', allows_photo: true, allows_story: true, method: 'signed_paper', obtained_by: admin.id, obtained_at: new Date('2026-10-01T00:00:00Z') })
      .returning('id');
    await db('media_consents').insert({ media_id: photo, consent_record_id: c.id });
    const list = (await get(admin, `/admin/data/media_consents?media_id=${photo}`).expect(200)).text;
    assert.match(list, new RegExp(`data-thumb--small[\\s\\S]*src="/media/${photo}\\?size=thumb" alt="" width="40" height="40"`));
    const row = (await get(admin, `/admin/data/media_consents/${photo},${c.id}`).expect(200)).text;
    assert.match(row, new RegExp(`data-thumb--small[\\s\\S]*src="/media/${photo}\\?size=thumb"`));
  });

  test('the preview widens nothing: a staff-only photo’s thumbnail is private to staff and a 404 for visitors', async () => {
    const hidden = await insertMedia({ kind: 'field_photo', review_status: 'pending', people_in_photo: 'unknown' });
    const staff = await get(admin, `/media/${hidden}?size=thumb`).expect(200);
    assert.equal(staff.headers['cache-control'], 'private, no-store');
    await request.get(`/media/${hidden}?size=thumb`).expect(404);
  });
});

describe('deleting a photo on the Data screen (§163, item 2)', () => {
  test('an unused picture: the page offers Delete, it is removed, and then it says it was already removed', async () => {
    const id = await insertMedia({ alt_text: 'Unused picture' });
    const page = (await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text;
    assert.match(page, /<button type="submit" class="button button--danger">Delete<\/button>/);
    const res = await form(admin, `/admin/data/media/${id}/delete`).expect(303);
    assert.equal(res.headers.location, `/admin/data/media/${id}`);
    assert.ok(await deletedAt(id));
    const again = decode((await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text);
    assert.match(again, /This file was already removed/);
    assert.doesNotMatch(again, /button--danger">Delete</);
  });

  test('a field app help picture is removed (it answered 404 “Page not found” before)', async () => {
    const [m] = await db('media')
      .insert({ kind: 'help_picture', mime_type: 'image/jpeg', width: 10, height: 10, byte_size: 100, sha256: sha(), keep_internal: true, review_status: 'rejected', people_in_photo: 'unknown' })
      .returning('id');
    await db('media_blobs').insert({ media_id: m.id, data: randomBytes(20) });
    const field = (await signedInCookie(['field'])).id;
    const helpId = randomUUID();
    await db('field_help_messages').insert({ id: helpId, user_id: field, message: 'The app will not open', media_id: m.id, device_created_at: new Date(), client_app_version: 'test' });
    const help = await import('../../src/services/field-help.js');
    const listed = async () => (await help.listHelpMessages({ page: 1 })).rows.find((r) => r.id === helpId);
    assert.equal((await help.getHelpMessage(helpId)).picture?.id, m.id, 'Field app help shows it before');
    assert.equal((await listed()).hasPicture, true);
    await get(admin, `/admin/data/media/${m.id}/delete`).expect(200);
    const res = await form(admin, `/admin/data/media/${m.id}/delete`, { reason: 'Sent by mistake' });
    assert.equal(res.status, 303, decode(res.text).slice(0, 300));
    assert.ok(await deletedAt(m.id));
    assert.ok(await db('audit_log').where({ action: 'media.delete', entity_id: m.id }).first(), 'audited as a media delete');
    assert.ok(await db('field_help_messages').where({ media_id: m.id }).first(), 'the help message itself is kept');
    // Team → Field app help treats it as gone, as the success message says.
    const after = await help.getHelpMessage(helpId);
    assert.equal(after.picture, null, 'the panel shows no picture');
    assert.equal(after.message, 'The app will not open');
    assert.equal((await listed()).hasPicture, false, 'the list row loses its picture mark');
    const panel = await get(admin, `/admin/team/help/${helpId}/panel`).expect(200);
    assert.doesNotMatch(panel.text, new RegExp(`/media/${m.id}`));
  });

  test('a University board file says it is kept with its record, with no Delete button; a POST is refused', async () => {
    const id = await insertMedia({ kind: 'document', mime_type: 'application/pdf', width: null, height: null, keep_internal: true, review_status: 'pending' });
    const page = decode((await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text);
    assert.match(page, /This one can’t be deleted/);
    assert.match(page, /belongs to a University board application or progress report/);
    assert.doesNotMatch(page, /button--danger">Delete</);
    const res = await form(admin, `/admin/data/media/${id}/delete`).expect(409);
    assert.match(decode(res.text), /belongs to a University board application/);
    assert.equal(await deletedAt(id), null);
  });

  test('a picture on the live website: the page names the place, links to it, offers no Delete; a POST is refused', async () => {
    const id = await insertMedia({ alt_text: 'Hero on the website' });
    await send(admin, 'put', block(HERO), { mediaId: id, altText: 'Hero on the website' }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    const page = decode((await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text);
    assert.match(page, /It can’t be deleted yet/);
    assert.match(page, /Choose a different picture there, or take it out, then come back/);
    assert.match(page, /<a href="\/admin\/website\?block=home\.hero\.image">Website, Home page: [^<]*\(on the website now\)<\/a>/);
    assert.doesNotMatch(page, /button--danger">Delete</);
    // The link opens the editor on the page with that picture.
    const go = await get(admin, '/admin/website?block=home.hero.image').expect(303);
    assert.equal(go.headers.location, '/admin/website?page=home');
    const res = await form(admin, `/admin/data/media/${id}/delete`).expect(409);
    assert.match(decode(res.text), /can’t be deleted while it is used/);
    assert.equal(await deletedAt(id), null);

    // Taken out in the editor and published: now it can go.
    await send(admin, 'put', block(HERO), { mediaId: null, altText: null }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    await form(admin, `/admin/data/media/${id}/delete`).expect(303);
    assert.ok(await deletedAt(id));
  });

  test('a picture only in an unpublished change says so', async () => {
    const id = await insertMedia({ alt_text: 'Draft hero' });
    await send(admin, 'put', block(HERO), { mediaId: id, altText: 'Draft hero' }).expect(200);
    const page = decode((await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text);
    assert.match(page, /Website, Home page: [^<]*\(an unpublished change\)/);
    assert.doesNotMatch(page, /button--danger">Delete</);
    await send(admin, 'post', `${block(HERO)}/discard`, {}).expect(200);
    const now = (await get(admin, `/admin/data/media/${id}/delete`).expect(200)).text;
    assert.match(now, /button--danger">Delete</, 'once the change is undone it can be deleted');
  });
});

describe('the Website editor: take a picture out, or undo the unpublished change (§163, item 3)', () => {
  const heroImg = (html) => new RegExp(`<img[^>]*data-cms-key="${HERO.replace(/\./g, '\\.')}"[^>]*>`).exec(html)?.[0] ?? null;
  const publicHome = async () => {
    cms.clearCache();
    return (await request.get('/').expect(200)).text;
  };

  test('Remove picture: the draft holds no picture, publishes cleanly, and the page then shows none', async () => {
    const id = await insertMedia({ alt_text: 'Live hero' });
    await send(admin, 'put', block(HERO), { mediaId: id, altText: 'Live hero' }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    assert.match(heroImg(await publicHome()) ?? '', new RegExp(`/media/${id}`));

    const removed = await send(admin, 'put', block(HERO), { mediaId: null, altText: null, decorative: false, focalX: null, focalY: null }).expect(200);
    assert.equal(removed.body.block.current.mediaId, null);
    assert.equal(removed.body.block.hasDraft, true, 'an unpublished change until Publish');
    assert.equal(removed.body.block.live.mediaId, id, 'the website still shows it');
    const summary = await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO], dryRun: true }).expect(200);
    assert.deepEqual(summary.body.problems, []);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    assert.equal(heroImg(await publicHome()), null, 'no hero picture on the website');
  });

  test('Undo the unpublished change: the draft picture goes, the live one (or none) is back', async () => {
    const live = await insertMedia({ alt_text: 'Live one' });
    const wrong = await insertMedia({ alt_text: 'Put in by mistake' });
    await send(admin, 'put', block(HERO), { mediaId: live, altText: 'Live one' }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    await send(admin, 'put', block(HERO), { mediaId: wrong, altText: 'Put in by mistake' }).expect(200);
    const undone = await send(admin, 'post', `${block(HERO)}/discard`, {}).expect(200);
    assert.equal(undone.body.block.current.mediaId, live);
    assert.equal(undone.body.block.hasDraft, false);

    // With no picture live, taking out a draft-only picture is simply no change.
    await send(admin, 'put', block(HERO), { mediaId: null, altText: null }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
    await send(admin, 'put', block(HERO), { mediaId: wrong, altText: 'Put in by mistake' }).expect(200);
    const out = await send(admin, 'put', block(HERO), { mediaId: null, altText: null }).expect(200);
    assert.equal(out.body.block.hasDraft, false, 'the same as the website again');
  });

  test('a place with no picture of its own offers Remove (defaultImage null); a founder who started with a portrait offers “Use the original picture”', async () => {
    assert.equal((await get(admin, block(HERO)).expect(200)).body.block.defaultImage, null, 'Home’s top picture: Remove picture is offered');
    // A starting founder card (cms.js R57): its version 1 names a committed portrait,
    // which the public page shows whenever no library photo is chosen.
    const { list } = (await get(admin, '/api/admin/content-lists/about.founders.items').expect(200)).body;
    const photo = list.items[0].fields.photo;
    assert.equal(photo.defaultImage.committed, true);
    assert.match(photo.defaultImage.src, /^\/img\/about\//);
    assert.ok(photo.defaultImage.alt, 'with its description');
    assert.equal(photo.live.image.src, photo.defaultImage.src, 'the editor shows the portrait the page shows');
    assert.equal(photo.live.image.isCommitted, true);

    // Choose a library photo, publish; then go back to the original: the page and the
    // editor agree on the portrait again.
    const id = await insertMedia({ alt_text: 'A founder' });
    await send(admin, 'put', block(photo.key), { mediaId: id, altText: 'A founder' }).expect(200);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [photo.key] }).expect(200);
    cms.clearCache();
    assert.match((await request.get('/about').expect(200)).text, new RegExp(`/media/${id}`));
    const back = await send(admin, 'put', block(photo.key), { mediaId: null, altText: photo.defaultImage.alt, focalX: null, focalY: null }).expect(200);
    assert.equal(back.body.block.current.image.src, photo.defaultImage.src);
    await send(admin, 'post', '/api/admin/content/publish', { keys: [photo.key] }).expect(200);
    cms.clearCache();
    const about = (await request.get('/about').expect(200)).text;
    assert.doesNotMatch(about, new RegExp(`/media/${id}`));
    const tag = about.match(/<img[^>]*>/g).find((t) => t.includes(`data-cms-key="${photo.key}"`));
    assert.ok(tag?.includes(`src="${photo.defaultImage.src}`), `the portrait is back on the page: ${tag}`);
    // Earlier versions draw the empty versions as the portrait too.
    const versions = (await get(admin, `${block(photo.key)}/versions`).expect(200)).body.versions;
    assert.ok(versions.filter((v) => !v.mediaId).every((v) => v.image.src === photo.defaultImage.src));
  });

  test('a picture place marked required can’t be published empty', async () => {
    await db('content_blocks').where({ key: HERO }).update({ required: true });
    try {
      const id = await insertMedia({ alt_text: 'Needed' });
      await send(admin, 'put', block(HERO), { mediaId: id, altText: 'Needed' }).expect(200);
      await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO] }).expect(200);
      const got = await get(admin, block(HERO)).expect(200);
      assert.equal(got.body.block.required, true, 'the editor is told, so it offers no Remove picture');
      await send(admin, 'put', block(HERO), { mediaId: null, altText: null }).expect(200);
      const summary = await send(admin, 'post', '/api/admin/content/publish', { keys: [HERO], dryRun: true }).expect(200);
      assert.ok(summary.body.problems.some((p) => p.code === 'required_empty' && /needs a picture/.test(p.message)), JSON.stringify(summary.body.problems));
      await send(admin, 'post', `${block(HERO)}/discard`, {}).expect(200);
    } finally {
      await db('content_blocks').where({ key: HERO }).update({ required: false });
    }
  });
});
