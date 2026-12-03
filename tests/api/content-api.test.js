// The website editor's API (§11.3 /api/admin/content and /api/admin/content-lists) and
// the Website screens: saving drafts, publishing a page or single items behind the
// §8.7 guardrails, earlier versions and Restore, lists (add, edit, reorder, remove),
// who may do what (§4: viewers look, editors and admins change and publish), and no
// approval queue any more (brief §2.4, DECISIONS "Website editor").
//
// Blocks are picked from the registry by their shape rather than by key, so a page
// module rewording or renaming its keys does not break these tests.

// Set-up: one database (plain seed, CMS registry synced) and four sessions from
// signedInCookie(). send() adds the CSRF header to every change, as the editor's
// browser script does. The tests share state: drafts saved in one test may be
// published or discarded in a later one, so they are meant to run top to bottom.
//
// What a failure usually means: a 403 where 200 was expected is a capability change in
// src/admin (who may edit); a 422 is a guardrail (length, required text, unsafe link,
// missing alt text or consent) that a registry change tripped.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const { setSetting } = await import('../../src/services/settings.js');
const { websiteViews, registryCoverage } = await import('../../src/services/website-editor.js');
const pathOfPage = async (name) => (await websiteViews()).find((v) => v.registryPages.includes(name) && v.path)?.path ?? null;
const { REGISTRY, LISTS } = await import('../../src/content/registry.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles };
}
// One request as a person; non-GET requests carry the CSRF header.
const send = (who, method, url, body) => {
  const r = request[method](url).set('Cookie', who.cookie);
  if (method !== 'get') r.set('X-CSRF-Token', who.csrf);
  return body === undefined ? r : r.send(body);
};
const block = (key) => `/api/admin/content/blocks/${encodeURIComponent(key)}`;

const people = {};

// Shapes the tests need, found in the registry.
// Blocks on the public pages, as opposed to emails, sign-in and error pages, which are
// edited elsewhere and have no page to preview.
const onPage = (b) => !['Emails', 'Staff sign-in', 'Error pages'].includes(b.page);
const textBlock = REGISTRY.find((b) => b.type === 'text' && b.required && b.maxLength >= 40 && b.maxLength <= 200 && onPage(b) && !/\{/.test(b.default));
const otherText = REGISTRY.find((b) => b.type === 'text' && b.page === textBlock.page && b.key !== textBlock.key && b.maxLength >= 20 && !/\{/.test(b.default));
const linkBlock = REGISTRY.find((b) => b.type === 'link' && onPage(b) && b.default.href.startsWith('/'));
const richBlock = REGISTRY.find((b) => b.type === 'rich_text' && onPage(b));
const tokenBlock = REGISTRY.find((b) => b.type === 'text' && /\{[a-z_]+\}/.test(b.default) && onPage(b));
const list = LISTS.find((l) => l.fields.some((f) => f.type === 'text' && f.required) && (!l.maxItems || l.maxItems >= 3));
const listText = list.fields.find((f) => f.type === 'text' && f.required);
const listImage = LISTS.flatMap((l) => l.fields.filter((f) => f.type === 'image').map((f) => ({ list: l, field: f })))[0];

async function makeMedia({ kind = 'site_image', peopleInPhoto = 'none', altText = null } = {}) {
  const [m] = await db('media')
    .insert({
      kind,
      mime_type: 'image/jpeg',
      width: 1600,
      height: 900,
      byte_size: 1234,
      sha256: randomBytes(32).toString('hex'),
      people_in_photo: peopleInPhoto,
      review_status: 'approved',
      alt_text: altText,
    })
    .returning('id');
  return m.id;
}

before(async () => {
  await cms.syncRegistry();
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
});

after(() => cms.clearCache());

// Viewers may look (and preview drafts) but not change; editors and admins change and
// publish; field accounts and visitors get nothing. The approval queue was removed on
// purpose (brief §2.4), so its routes must stay gone.
describe('who may use the editor (§4)', () => {
  test('viewers read but cannot change; field accounts and visitors get nothing', async () => {
    await send(people.viewer, 'get', `/api/admin/content?page=${encodeURIComponent(textBlock.page)}`).expect(200);
    await send(people.viewer, 'get', block(textBlock.key)).expect(200);
    await send(people.viewer, 'put', block(textBlock.key), { textValue: 'Viewer words' }).expect(403);
    await send(people.viewer, 'post', '/api/admin/content/publish', { keys: [textBlock.key] }).expect(403);
    await send(people.viewer, 'post', `/api/admin/content-lists/${list.key}/items`, {}).expect(403);
    await send(people.field, 'get', `/api/admin/content?page=${encodeURIComponent(textBlock.page)}`).expect(403);
    await request.get(block(textBlock.key)).expect(401);
  });

  test('changes need the CSRF header', async () => {
    const res = await request.put(block(textBlock.key)).set('Cookie', people.editor.cookie).send({ textValue: 'No token' }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('there is no approval queue: approve and send-back are gone', async () => {
    await send(people.admin, 'post', '/api/admin/content/approve', { keys: [textBlock.key] }).expect(404);
    await send(people.admin, 'post', '/api/admin/content/send-back', { keys: [textBlock.key], note: 'x' }).expect(404);
  });

  test('the page list covers every registry page; the Website screen renders for viewers', async () => {
    const res = await send(people.viewer, 'get', '/api/admin/content').expect(200);
    assert.equal(res.body.canEdit, false);
    assert.equal(res.body.views.find((v) => v.id === 'home').path, '/');
    assert.deepEqual(registryCoverage(), [], 'every registry page is in some view (Emails are in Inquiries)');

    for (const url of ['/admin/website', '/admin/website?page=about', '/admin/website?page=projects']) {
      const page = await send(people.viewer, 'get', url).expect(200);
      assert.doesNotMatch(page.text, /\b(slug|JSON|block key|CRUD)\b/, `${url} uses plain language (§2.9)`);
    }
    // The central redirect table keeps the old page name; the editor turns it into its view.
    const old = await send(people.viewer, 'get', `/admin/website/text?page=${encodeURIComponent('About')}`).expect(301);
    assert.equal(old.headers.location, '/admin/website?page=About');
    assert.equal((await send(people.viewer, 'get', old.headers.location).expect(301)).headers.location, '/admin/website?page=about');
  });

  test('?edit=1 is the editor only for editors and admins (§8.3)', async () => {
    const asEditor = await send(people.editor, 'get', '/?edit=1').expect(200);
    assert.match(asEditor.text, /data-cms-type="/);
    const asViewer = await send(people.viewer, 'get', '/?edit=1').expect(200);
    assert.doesNotMatch(asViewer.text, /data-cms-type="/, 'a viewer gets the read-only preview');
    const visitor = await request.get('/?edit=1').expect(200);
    assert.doesNotMatch(visitor.text, /data-cms-type="/);
  });
});

// The draft and publish cycle: a draft is invisible to visitors until published; each
// publish records who and when, with the text before and after in the audit log; an
// unchanged autosave adds no version; a save from a stale page is refused (409); and
// Restore copies an earlier version into a new draft instead of rewriting history.
describe('drafts, publishing and versions (§8.3, §8.5)', () => {
  test('a saved draft is not public until published; publishing records who and when', async () => {
    const draft = `Draft words ${process.pid}`;
    const saved = await send(people.editor, 'put', block(textBlock.key), { textValue: draft }).expect(200);
    assert.equal(saved.body.block.hasDraft, true);
    assert.equal(saved.body.block.current.textValue, draft);
    assert.notEqual(saved.body.block.live.textValue, draft);

    const path = await pathOfPage(textBlock.page);
    if (path) {
      cms.clearCache();
      const visitor = await request.get(path).expect(200);
      assert.ok(!visitor.text.includes(draft), 'visitors never see a draft');
      const preview = await send(people.editor, 'get', `${path}?preview=1`).expect(200);
      assert.ok(preview.text.includes(draft), 'staff preview shows it');
    }

    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [textBlock.key], dryRun: true }).expect(200);
    assert.equal(summary.body.count, 1);
    assert.deepEqual(summary.body.pages, [textBlock.page]);
    assert.equal(summary.body.changes[0].after, draft);
    assert.equal(summary.body.sendForApproval, false);

    const out = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [textBlock.key] }).expect(200);
    assert.equal(out.body.published, 1);
    const row = await db('content_blocks').where({ key: textBlock.key }).first();
    assert.equal(row.published_by, people.editor.id);
    assert.ok(row.published_at);
    assert.equal(row.draft_version_id, row.published_version_id);
    const logged = await db('audit_log').where({ action: 'content.publish', entity_id: String(row.id) }).orderBy('id', 'desc').first();
    assert.equal(logged.after.textValue, draft, 'the audit keeps the text after');
    assert.notEqual(logged.before.textValue, draft, 'and before');
  });

  test('saving what is already saved creates no version; stale saves are refused', async () => {
    const id = (await db('content_blocks').where({ key: otherText.key }).first()).id;
    const first = await send(people.editor, 'put', block(otherText.key), { textValue: 'Same text twice' }).expect(200);
    const count = async () => Number((await db('content_versions').where({ block_id: id }).count({ n: '*' }).first()).n);
    const n = await count();
    await send(people.editor, 'put', block(otherText.key), { textValue: 'Same text twice', expectedUpdatedAt: first.body.block.updatedAt }).expect(200);
    assert.equal(await count(), n, 'autosave of unchanged text adds nothing');
    const stale = await send(people.editor, 'put', block(otherText.key), { textValue: 'Late', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }).expect(409);
    assert.equal(stale.body.error.code, 'stale_update');
  });

  test('earlier versions list who and when; Restore copies one into a new draft; Discard goes back to live', async () => {
    const live = (await send(people.editor, 'get', block(otherText.key)).expect(200)).body.block.live.textValue;
    const res = await send(people.viewer, 'get', `${block(otherText.key)}/versions`).expect(200);
    assert.ok(res.body.versions.length >= 2);
    const first = res.body.versions.at(-1);
    assert.equal(first.versionNo, 1);
    assert.equal(first.savedBy, 'Starting text');
    assert.ok(res.body.versions[0].isDraft, 'the newest is the pending draft');

    const restored = await send(people.editor, 'post', `${block(otherText.key)}/restore/${first.id}`, {}).expect(200);
    assert.equal(restored.body.block.current.textValue, first.textValue);
    const audit = await db('audit_log').where({ action: 'content.restore' }).orderBy('id', 'desc').first();
    assert.equal(audit.after.restoredVersionNo, 1);

    // A version of another block can't be restored into this one.
    const foreign = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').whereNot('b.key', otherText.key).first('v.id');
    await send(people.editor, 'post', `${block(otherText.key)}/restore/${foreign.id}`, {}).expect(404);

    const discarded = await send(people.editor, 'post', `${block(otherText.key)}/discard`, {}).expect(200);
    assert.equal(discarded.body.block.hasDraft, false);
    assert.equal(discarded.body.block.current.textValue, live);
  });

  test('publishing a whole page publishes its drafts and nothing else', async () => {
    const pageKeys = REGISTRY.filter((b) => b.page === textBlock.page && b.type === 'text' && !/\{/.test(b.default) && b.maxLength >= 20).slice(0, 2);
    for (const b of pageKeys) await send(people.editor, 'put', block(b.key), { textValue: `Page ${b.key.slice(-12)}` }).expect(200);
    const elsewhere = REGISTRY.find((b) => b.type === 'text' && b.page !== textBlock.page && onPage(b) && b.maxLength >= 20 && !/\{/.test(b.default));
    await send(people.editor, 'put', block(elsewhere.key), { textValue: 'Another page' }).expect(200);

    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { page: textBlock.page, dryRun: true }).expect(200);
    assert.equal(summary.body.count, pageKeys.length);
    await send(people.editor, 'post', '/api/admin/content/publish', { page: textBlock.page }).expect(200);
    for (const b of pageKeys) assert.equal((await send(people.viewer, 'get', block(b.key))).body.block.hasDraft, false);
    assert.equal((await send(people.viewer, 'get', block(elsewhere.key))).body.block.hasDraft, true, 'other pages keep their drafts');
    await send(people.editor, 'post', `${block(elsewhere.key)}/discard`, {}).expect(200);

    const nothing = await send(people.editor, 'post', '/api/admin/content/publish', { page: textBlock.page }).expect(200);
    assert.equal(nothing.body.published, 0);
  });

  test('unknown keys are a 404, not a crash', async () => {
    await send(people.editor, 'get', block('no.such.key')).expect(404);
    await send(people.editor, 'put', block('no.such.key'), { textValue: 'x' }).expect(404);
  });
});

// What stops a mistake from reaching the public site: required text cannot be published
// empty, lengths are capped, formatted text is sanitised to the allowlist, the accent
// colour must pass the contrast rule, links must be safe, and an image needs a
// description (unless decorative) and, for a photo of people, usable consent.
describe('guardrails (§8.7)', () => {
  test('a required text can be saved empty as a draft but not published', async () => {
    await send(people.editor, 'put', block(textBlock.key), { textValue: '   ' }).expect(200);
    const res = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [textBlock.key] }).expect(422);
    assert.equal(res.body.error.code, 'cannot_publish');
    assert.equal(res.body.error.details.problems[0].code, 'required_empty');
    assert.equal(res.body.error.details.problems[0].key, textBlock.key);
    await send(people.editor, 'post', `${block(textBlock.key)}/discard`, {}).expect(200);
  });

  test('maximum lengths are enforced on save', async () => {
    const res = await send(people.editor, 'put', block(textBlock.key), { textValue: 'x'.repeat(textBlock.maxLength + 1) }).expect(422);
    assert.equal(res.body.error.code, 'too_long');
  });

  test('formatted text is sanitized to the allowlist', async () => {
    const res = await send(people.editor, 'put', block(richBlock.key), {
      textValue: '<p onclick="x()">Hello <strong>there</strong><script>alert(1)</script> <a href="javascript:alert(1)">bad</a> <a href="https://example.org">good</a></p><img src=x onerror=alert(1)>',
    }).expect(200);
    const html = res.body.block.current.textValue;
    assert.doesNotMatch(html, /script|onclick|onerror|javascript:|<img/);
    assert.match(html, /<strong>there<\/strong>/);
    assert.match(html, /<a href="https:\/\/example.org" rel="noopener">good<\/a>/);
    await send(people.editor, 'post', `${block(richBlock.key)}/discard`, {}).expect(200);
  });

  // All text & images shows the brand accent as a plain text box (only Website → Brand
  // checks it while typing), so publishing applies the §6.4 colour rule itself.
  test('the accent colour can’t be published unless it passes the §6.4 contrast rule', async () => {
    const key = 'global.brand.accent';
    await send(people.admin, 'put', block(key), { textValue: '#ffff00' }).expect(200);
    const res = await send(people.admin, 'post', '/api/admin/content/publish', { keys: [key] }).expect(422);
    assert.equal(res.body.error.details.problems[0].code, 'bad_colour');
    assert.match(res.body.error.details.problems[0].message, /light page background/);
    await send(people.admin, 'put', block(key), { textValue: '#287a57' }).expect(200);
    const ok = await send(people.admin, 'post', '/api/admin/content/publish', { keys: [key], dryRun: true }).expect(200);
    assert.equal(ok.body.problems.length, 0, 'the default Forest Green is always allowed');
    await send(people.admin, 'post', `${block(key)}/discard`, {}).expect(200);
  });

  test('links: unsafe destinations are refused; unknown pages are a warning, not a block', async () => {
    const bad = await send(people.editor, 'put', block(linkBlock.key), { href: 'javascript:alert(1)' }).expect(422);
    assert.equal(bad.body.error.code, 'bad_link');
    await send(people.editor, 'put', block(linkBlock.key), { href: '/no-such-page' }).expect(200);
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [linkBlock.key], dryRun: true }).expect(200);
    assert.equal(summary.body.problems.length, 0);
    assert.equal(summary.body.warnings[0].code, 'unknown_page');
    await send(people.editor, 'put', block(linkBlock.key), { href: linkBlock.default.href }).expect(200);
    const ok = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [linkBlock.key], dryRun: true }).expect(200);
    assert.equal(ok.body.warnings.filter((w) => w.code === 'unknown_page').length, 0, 'a real page is not warned about');
    await send(people.editor, 'post', `${block(linkBlock.key)}/discard`, {}).expect(200);
  });

  test('dropping a {token} the website fills in is pointed out', { skip: !tokenBlock && 'no block with a token' }, async () => {
    await send(people.editor, 'put', block(tokenBlock.key), { textValue: 'No token here' }).expect(200);
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [tokenBlock.key], dryRun: true }).expect(200);
    assert.ok(summary.body.warnings.some((w) => w.code === 'missing_token'));
    await send(people.editor, 'post', `${block(tokenBlock.key)}/discard`, {}).expect(200);
  });

  test('images need a description unless decorative, and a field photo needs usable consent', { skip: !listImage && 'no list with an image field' }, async () => {
    const added = await send(people.editor, 'post', `/api/admin/content-lists/${listImage.list.key}/items`, {
      values: Object.fromEntries(listImage.list.fields.filter((f) => f.type === 'text').map((f) => [f.name, 'Example words'])),
    }).expect(201);
    const itemId = added.body.item.id;
    const key = `${listImage.list.key}.${itemId}.${listImage.field.name}`;

    // A described library photo brings its description along.
    const described = await makeMedia({ altText: 'People at a water tank' });
    const withAlt = await send(people.editor, 'put', block(key), { mediaId: described }).expect(200);
    assert.equal(withAlt.body.block.current.altText, 'People at a water tank');

    const undescribed = await makeMedia();
    await send(people.editor, 'put', block(key), { mediaId: undescribed, altText: '' }).expect(200);
    let res = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [key], dryRun: true }).expect(200);
    assert.ok(res.body.problems.some((p) => p.code === 'missing_alt'));
    await send(people.editor, 'post', '/api/admin/content/publish', { keys: [key] }).expect(422);

    await send(people.editor, 'put', block(key), { decorative: true }).expect(200);
    res = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [key], dryRun: true }).expect(200);
    assert.equal(res.body.problems.length, 0, 'a decorative image needs no description');

    const noConsent = await makeMedia({ kind: 'field_photo', peopleInPhoto: 'yes' });
    await send(people.editor, 'put', block(key), { mediaId: noConsent, altText: 'Someone smiling', decorative: false }).expect(200);
    res = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [key], dryRun: true }).expect(200);
    assert.ok(res.body.problems.some((p) => p.code === 'media_not_usable'));

    const doc = (await db('media').insert({ kind: 'document', mime_type: 'application/pdf', byte_size: 10, sha256: randomBytes(32).toString('hex'), review_status: 'approved' }).returning('id'))[0].id;
    const notImage = await send(people.editor, 'put', block(key), { mediaId: doc }).expect(422);
    assert.equal(notImage.body.error.code, 'media_not_found');

    await send(people.editor, 'delete', `/api/admin/content-lists/${listImage.list.key}/items/${itemId}`).expect(200);
  });
});

// Repeating items (board members, ways to give...). New items, new order and removals
// are all staged as drafts and go live together when the page is published.
describe('lists (§8.3)', () => {
  let ids = [];

  test('items are added as drafts, edited, and published with their page', async () => {
    for (const title of ['First item', 'Second item']) {
      const values = { [listText.name]: title };
      for (const f of list.fields) if (f.required && f.type === 'text' && f.name !== listText.name) values[f.name] = 'Required words';
      for (const f of list.fields) if (f.required && f.type === 'rich_text') values[f.name] = '<p>Required words</p>';
      const res = await send(people.editor, 'post', `/api/admin/content-lists/${list.key}/items`, { values }).expect(201);
      assert.equal(res.body.item.status, 'draft');
      ids.push(res.body.item.id);
    }
    const res = await send(people.editor, 'patch', `/api/admin/content-lists/${list.key}/items/${ids[1]}`, { fields: { [listText.name]: { textValue: 'Second item, edited' } } }).expect(200);
    assert.equal(res.body.list.items.find((i) => i.id === ids[1]).fields[listText.name].current.textValue, 'Second item, edited');
    await send(people.editor, 'patch', `/api/admin/content-lists/${list.key}/items/${ids[1]}`, { fields: { nope: { textValue: 'x' } } }).expect(400);

    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [`${list.key}.${ids[0]}.${listText.name}`], dryRun: true }).expect(200);
    assert.equal(summary.body.changes.filter((c) => c.kind === 'new_item').length, 1, 'a field of a new item brings the whole item');

    await send(people.editor, 'post', '/api/admin/content/publish', { page: list.page }).expect(200);
    const statuses = await db('content_list_items').whereIn('id', ids).pluck('status');
    assert.deepEqual(statuses, ['published', 'published']);
    cms.clearCache();
    const path = await pathOfPage(list.page);
    if (path) assert.ok((await request.get(path).expect(200)).text.includes('Second item, edited'), 'the new item is on the website');
  });

  test('reorder needs every item exactly once, and is audited', async () => {
    const current = (await send(people.viewer, 'get', `/api/admin/content-lists/${list.key}`).expect(200)).body.list.items.map((i) => i.id);
    const reversed = [...current].reverse();
    const res = await send(people.editor, 'post', `/api/admin/content-lists/${list.key}/items/reorder`, { itemIds: reversed }).expect(200);
    assert.deepEqual(
      res.body.list.items.map((i) => i.id),
      reversed,
    );
    await send(people.editor, 'post', `/api/admin/content-lists/${list.key}/items/reorder`, { itemIds: reversed.slice(1) }).expect(409);
    // Staged: the new order goes live, and into Activity history, when published.
    await send(people.editor, 'post', '/api/admin/content/publish', { lists: [list.key] }).expect(200);
    const audit = await db('audit_log').where({ action: 'content.list_reorder' }).orderBy('id', 'desc').first();
    assert.deepEqual(audit.after.order.filter((id) => reversed.includes(id)), reversed.filter((id) => audit.after.order.includes(id)));
  });

  test('a removed item can be put back as a draft', async () => {
    // A live item is removed when the page is next published (staged).
    const staged = await send(people.editor, 'delete', `/api/admin/content-lists/${list.key}/items/${ids[0]}`).expect(200);
    assert.equal(staged.body.list.items.find((i) => i.id === ids[0]).pendingRemove, true);
    await send(people.editor, 'post', '/api/admin/content/publish', { lists: [list.key] }).expect(200);
    const listed = await send(people.viewer, 'get', `/api/admin/content-lists/${list.key}`).expect(200);
    assert.ok(!listed.body.list.items.some((i) => i.id === ids[0]));
    assert.ok(listed.body.removed.some((r) => r.id === ids[0]));
    await send(people.editor, 'get', block(`${list.key}.${ids[0]}.${listText.name}`)).expect(404);
    const back = await send(people.editor, 'post', `/api/admin/content-lists/${list.key}/items/${ids[0]}/restore`, {}).expect(200);
    assert.equal(back.body.list.items.find((i) => i.id === ids[0]).status, 'draft');
  });
});

// The retired require_publish_approval setting is switched on here on purpose, to prove
// it no longer changes anything; the after() hook turns it off again.
describe('no approval queue (brief §2.4)', () => {
  before(() => setSetting('require_publish_approval', true, { id: people.admin.id }));
  after(() => setSetting('require_publish_approval', false, { id: people.admin.id }));

  test('an editor publishes straight away, even with the old setting on', async () => {
    const words = `Editor words ${process.pid}`;
    await send(people.editor, 'put', block(textBlock.key), { textValue: words }).expect(200);
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [textBlock.key], dryRun: true }).expect(200);
    assert.equal(summary.body.count, 1);
    const out = await send(people.editor, 'post', '/api/admin/content/publish', { keys: [textBlock.key] }).expect(200);
    assert.equal(out.body.published, 1);
    const row = await db('content_blocks').where({ key: textBlock.key }).first();
    assert.equal(row.published_by, people.editor.id);
    assert.equal(row.approval_requested_at, null);
    assert.equal(await db('audit_log').where({ action: 'content.request_approval', entity_id: String(row.id) }).first(), undefined);
  });

  test('a view is published as one: its pages, the keys its page shows and its lists', async () => {
    await send(people.editor, 'put', block(textBlock.key), { textValue: `Page words ${process.pid}` }).expect(200);
    await send(people.editor, 'put', block(otherText.key), { textValue: `Other words ${process.pid}` }).expect(200);
    const target = { pages: [textBlock.page], keys: [otherText.key], lists: [list.key] };
    const summary = await send(people.editor, 'post', '/api/admin/content/publish', { ...target, dryRun: true }).expect(200);
    assert.ok(summary.body.count >= 2);
    const out = await send(people.editor, 'post', '/api/admin/content/publish', target).expect(200);
    assert.equal(out.body.published, summary.body.count);
    await send(people.editor, 'post', '/api/admin/content/publish', {}).expect(400);
  });

  test('an editor may change the order visitors see and take a live item down', async () => {
    const listUrl = `/api/admin/content-lists/${list.key}`;
    const values = { [listText.name]: 'Order test' };
    for (const f of list.fields) if (f.required && f.type === 'text' && f.name !== listText.name) values[f.name] = 'Required words';
    for (const f of list.fields) if (f.required && f.type === 'rich_text') values[f.name] = '<p>Required words</p>';
    const items = async () => (await send(people.viewer, 'get', listUrl).expect(200)).body.list.items;
    while ((await items()).filter((i) => i.status === 'published').length < 2) {
      const added = await send(people.editor, 'post', `${listUrl}/items`, { values }).expect(201);
      await send(people.editor, 'post', '/api/admin/content/publish', { keys: [`${list.key}.${added.body.item.id}.${listText.name}`] }).expect(200);
    }
    const current = (await items()).map((i) => i.id);
    const [a, b] = (await items()).filter((i) => i.status === 'published').map((i) => i.id);
    const swapped = current.map((id) => (id === a ? b : id === b ? a : id));
    await send(people.editor, 'post', `${listUrl}/items/reorder`, { itemIds: swapped }).expect(200);
    await send(people.editor, 'post', '/api/admin/content/publish', { lists: [list.key] }).expect(200);
    const moved = await db('audit_log').where({ action: 'content.list_reorder' }).orderBy('id', 'desc').first();
    assert.equal(moved.after.websiteChanged, true);
    const liveBefore = current.filter((id) => moved.before.order.includes(id));
    assert.deepEqual(moved.before.order, liveBefore, 'the audit keeps the order to go back to');
    await send(people.editor, 'delete', `${listUrl}/items/${a}`).expect(200);
    await send(people.editor, 'post', '/api/admin/content/publish', { lists: [list.key] }).expect(200);
  });
});

// Words that come from records (a pillar, a document, a project) are not CMS blocks. The
// visual editor asks this API where each kind is edited so it can link there instead.
describe('dynamic content (§8.1 data-cms-source)', () => {
  test('a record says where it is edited', async () => {
    const pillar = await db('pillars').orderBy('id').first('id', 'name');
    const res = await send(people.viewer, 'get', `/api/admin/content/sources/pillar/${pillar.id}`).expect(200);
    assert.deepEqual(res.body.source, { type: 'pillar', id: String(pillar.id), area: 'Data → Pillars', name: pillar.name, href: '/admin/data/pillars', from: 'data' });
    const unknown = await send(people.viewer, 'get', '/api/admin/content/sources/no_such_kind/12').expect(200);
    assert.equal(unknown.body.source.href, null);
    const missing = await send(people.viewer, 'get', '/api/admin/content/sources/partner/999999').expect(200);
    assert.equal(missing.body.source.href, null, 'a record that does not exist has nowhere to go');
    const wrongId = await send(people.viewer, 'get', '/api/admin/content/sources/story/12').expect(200);
    assert.equal(wrongId.body.source.href, null, 'a number where a story id is expected is just not found');
  });

  // Every kind the public views mark with cms.source() that has an admin screen (§8.3).
  test('documents, photos and the inquiry form’s choices point to their own screens', async () => {
    const source = async (type, id) => (await send(people.viewer, 'get', `/api/admin/content/sources/${type}/${id}`).expect(200)).body.source;
    const media = await makeMedia({ altText: 'Annual report cover' });
    const [docFile] = await db('media').insert({ kind: 'document', mime_type: 'application/pdf', byte_size: 10, sha256: randomBytes(32).toString('hex'), review_status: 'approved' }).returning('id');
    const [doc] = await db('public_documents').insert({ title: 'Example annual report', category: 'annual_report', media_id: docFile.id }).returning('id');

    assert.deepEqual(await source('document', doc.id), { type: 'document', id: String(doc.id), area: 'Website → Reports & documents', name: 'Example annual report', href: `/admin/website/documents#doc-${doc.id}`, from: 'website' });
    assert.equal((await source('media', media)).href, null, 'a website photo has no screen of its own (Photos & files is gone)');
    assert.equal((await source('map_tour', 'all')).href, '/admin/website?page=projects');
    // web-late-requests 2: a flyer on the Share page opens Website → Share kit.
    assert.deepEqual(await source('share_kit', 'square'), { type: 'share_kit', id: 'square', area: 'Website', name: 'Share kit', href: '/admin/website?page=share-kit', from: 'projects' });
    for (const [type, table, area] of [
      ['giving_range', 'giving_ranges', 'Data → Giving ranges'],
      ['support_type', 'support_types', 'Data → Support types'],
      ['inquiry_type', 'inquiry_types', 'Data → Inquiry types'],
    ]) {
      const row = await db(table).orderBy('id').first('id', 'label');
      assert.deepEqual(await source(type, row.id), { type, id: String(row.id), area, name: row.label, href: `/admin/data/${table}`, from: 'data' });
    }
  });
});
