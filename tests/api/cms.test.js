// Website content (§8): the registry sync (§8.1), the rendering helpers (§8.2) with
// their escaping and rich-text allowlist, placeholders (§8.8), drafts in the visual
// editor, the 30 s cache and its bypass in edit mode, lists, and the image fallback
// after a consent withdrawal (§9.9).

// How the CMS works, in brief. Every editable word on the public site is declared once
// in src/content/registry.js (a key such as home.hero.kicker, its type, default and
// length limit). At boot, syncRegistry() makes a content_blocks row per key, with a
// published version 1 in content_versions. Editors save drafts and publish new
// versions (services/versions.js); templates print words through the helpers
// (text, rich, link, img, list), which escape them and mark the element with
// data-cms-key so the visual editor can find it. Public content is cached for 30 s.
//
// Set-up: one database (plain seed) and the app. Most tests call the helpers directly
// through helpers(), which builds the same request-like object a page would get;
// a few go through HTTP to test caching and edit mode. The cache is cleared before
// each test (beforeEach) so one test's reads never leak into the next. Some tests write
// unsafe values straight into content_versions to prove rendering sanitises again
// instead of trusting the database.
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { db, request, agent } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');
const { REGISTRY, LISTS } = await import('../../src/content/registry.js');

let editor;
let viewer;
let firstSync;

before(async () => {
  firstSync = await cms.syncRegistry();
  editor = await createUser({ roles: ['editor'] });
  viewer = await createUser({ roles: ['viewer'] });
});

beforeEach(() => cms.clearCache());

// The content_blocks id for a registry key.
const blockId = async (key) => (await db('content_blocks').where({ key }).first('id')).id;

/** Helpers as a page would get them, for a visitor (default) or a signed-in user. */
async function helpers({ user = null, query = {} } = {}) {
  const req = { user, query };
  req.cmsMode = cms.cmsMode(req);
  req.cmsContent = await cms.loadContent({ fresh: req.cmsMode !== 'public' });
  return cms.helpersFor(req);
}
const asEditor = () => helpers({ user: { id: editor.id, roles: ['editor'] }, query: { edit: '1' } });

// Save a draft and publish it, as an editor would with the Publish button.
async function publishText(key, textValue, extra = {}) {
  const id = await blockId(key);
  await versions.saveDraft('content_block', id, { textValue, ...extra }, { user: editor });
  await versions.publish('content_block', id, { user: editor });
  return id;
}

async function makeMedia({ kind = 'site_image', peopleInPhoto = 'none', width = 1600, height = 900 } = {}) {
  const [m] = await db('media')
    .insert({
      kind,
      mime_type: 'image/jpeg',
      width,
      height,
      byte_size: 1234,
      sha256: randomBytes(32).toString('hex'),
      people_in_photo: peopleInPhoto,
      review_status: 'approved',
    })
    .returning('id');
  return m.id;
}

// The boot-time sync. It must be idempotent, never overwrite the owner's words, still
// follow a changed code default for blocks nobody has touched (audited as a system
// publish), skip a block another transaction holds instead of waiting on it, and stay
// correct when two app instances boot at the same moment.
describe('syncRegistry (§8.1)', () => {
  test('the first run inserts every key as published version 1', async () => {
    assert.equal(firstSync.inserted, REGISTRY.length);
    assert.equal(firstSync.listsInserted, LISTS.length);
    const { rows } = await db.raw(`
      select count(*)::int as n,
             count(*) filter (where b.published_version_id = b.draft_version_id and v.version_no = 1)::int as v1
      from content_blocks b join content_versions v on v.id = b.published_version_id
      where b.key not like '%.items.%' and b.key not like 'about.board.members.%'`);
    assert.equal(rows[0].n, REGISTRY.length);
    assert.equal(rows[0].v1, REGISTRY.length);
    const placeholders = await db('content_blocks').where({ is_placeholder: true }).pluck('key');
    assert.deepEqual(placeholders.sort(), REGISTRY.filter((b) => b.placeholder).map((b) => b.key).sort());
  });

  test('it is idempotent: a second run adds nothing', async () => {
    const count = async () => ({
      blocks: (await db('content_blocks').count({ n: '*' }))[0].n,
      versions: (await db('content_versions').count({ n: '*' }))[0].n,
      items: (await db('content_list_items').count({ n: '*' }))[0].n,
    });
    const before = await count();
    const again = await cms.syncRegistry();
    assert.deepEqual(again, { inserted: 0, updated: 0, refreshed: 0, listsInserted: 0, itemsInserted: 0, imported: 0 });
    assert.deepEqual(await count(), before);
  });

  test('a block nobody has edited follows a changed default; an edited one never does', async () => {
    // Simulate a default that was different when the block was first synced.
    const untouched = await blockId('home.tour.rail_label');
    await db('content_versions').where({ block_id: untouched, version_no: 1 }).update({ text_value: 'Old default' });
    await db('content_blocks').where({ id: untouched }).update({ is_placeholder: true });

    // Same situation, except an editor once saved (and then discarded) a draft.
    const touched = await blockId('home.tour.reduce_motion');
    await versions.saveDraft('content_block', touched, { textValue: 'Back' }, { user: editor });
    await versions.discardDraft('content_block', touched);
    await db('content_versions').where({ block_id: touched, version_no: 1 }).update({ text_value: 'Old default' });

    const out = await cms.syncRegistry();
    assert.equal(out.refreshed, 1);
    const live = await versions.getLive('content_block', untouched);
    assert.equal(live.textValue, 'Project stops');
    assert.equal(live.versionNo, 2, 'a new version; version 1 stays in the history');
    assert.equal((await db('content_blocks').where({ id: untouched }).first()).is_placeholder, false);
    assert.equal((await versions.getLive('content_block', touched)).textValue, 'Old default');
    assert.equal((await cms.syncRegistry()).refreshed, 0, 'and it settles');

    // It changed live public text, so it is in the audit log like any publish (§15).
    const logged = await db('audit_log').where({ action: 'content.publish', entity_type: 'content_block', entity_id: String(untouched) }).orderBy('id', 'desc').first();
    assert.ok(logged, 'a refresh from code is audited');
    assert.equal(logged.actor_user_id, null);
    assert.equal(logged.actor_label, 'system');
    assert.deepEqual([logged.before.textValue, logged.before.versionNo], ['Old default', 1]);
    assert.deepEqual([logged.after.textValue, logged.after.versionNo], ['Project stops', 2]);
  });

  test('a block an editor is saving during the sync is left to the editor: no wait, no error', async () => {
    const id = await blockId('home.tour.load_map');
    await db('content_versions').where({ block_id: id, version_no: 1 }).update({ text_value: 'Old default' });

    // The editor's save is written but not yet committed, and holds the block's row.
    let release;
    const held = new Promise((r) => (release = r));
    let saved;
    const onSaved = new Promise((resolve, reject) => {
      saved = db
        .transaction(async (trx) => {
          const out = await versions.saveDraft('content_block', id, { textValue: 'Editor words' }, { user: editor, trx });
          resolve(out);
          await held;
        })
        .catch(reject);
    });
    const draft = await onSaved;
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('the sync waited for the editor')), 5000));
      const out = await Promise.race([cms.syncRegistry(), timeout]);
      assert.equal(out.refreshed, 0);
    } finally {
      release();
      await saved;
    }

    const row = await db('content_blocks').where({ id }).first();
    assert.equal(row.draft_version_id, draft.version.id, 'the editor’s draft is still the working copy');
    assert.equal((await versions.getDraft('content_block', id)).textValue, 'Editor words');
    assert.equal((await versions.getLive('content_block', id)).textValue, 'Old default');
    assert.equal((await cms.syncRegistry()).refreshed, 0, 'once edited, the block is never refreshed');
    await versions.discardDraft('content_block', id);
  });

  test('a block held by another transaction is skipped now and refreshed on a later boot', async () => {
    const held = await blockId('home.tour.skip_link');
    const free = await blockId('home.tour.map_label');
    for (const id of [held, free]) await db('content_versions').where({ block_id: id, version_no: 1 }).update({ text_value: 'Old default' });

    let release;
    const gate = new Promise((r) => (release = r));
    let locked;
    const holder = db.transaction(async (trx) => {
      await trx('content_blocks').where({ id: held }).forUpdate().first();
      locked();
      await gate;
    });
    await new Promise((r) => (locked = r));
    try {
      assert.equal((await cms.syncRegistry()).refreshed, 1);
      assert.equal((await versions.getLive('content_block', free)).textValue, 'Map of the Solomon Islands with project locations');
      assert.equal((await versions.getLive('content_block', held)).textValue, 'Old default');
    } finally {
      release();
      await holder;
    }
    assert.equal((await cms.syncRegistry()).refreshed, 1);
    assert.equal((await versions.getLive('content_block', held)).textValue, 'Skip the map tour');
  });

  test('two instances booting at once insert each key exactly once', async () => {
    await db('content_blocks').where({ key: 'home.tour.cue' }).update({ published_version_id: null, draft_version_id: null });
    await db('content_blocks').where({ key: 'home.tour.cue' }).del();
    const [a, b] = await Promise.all([cms.syncRegistry(), cms.syncRegistry()]);
    assert.equal(a.inserted + b.inserted, 1);
    const versionsOfCue = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('b.key', 'home.tour.cue').count({ n: '*' });
    assert.equal(versionsOfCue[0].n, 1);
  });

  test('it never overwrites edited content, but refreshes labels from the code', async () => {
    const id = await publishText('about.team.size', 'Edited by the owner.');
    await db('content_blocks').where({ id }).update({ label: 'Old label', page: 'Old page' });
    const out = await cms.syncRegistry();
    assert.equal(out.inserted, 0);
    assert.ok(out.updated >= 1);
    const row = await db('content_blocks').where({ id }).first();
    assert.equal(row.label, 'Sentence about the size of the team');
    assert.equal(row.page, 'About');
    assert.equal((await versions.getLive('content_block', id)).textValue, 'Edited by the owner.');
  });

  test('a list’s default items are created once and never brought back', async () => {
    const list = await db('content_lists').where({ key: 'donate.ways.items' }).first('id');
    const items = await db('content_list_items').where({ list_id: list.id }).orderBy('sort_order');
    assert.equal(items.length, 4);
    assert.ok(items.every((i) => i.status === 'published'));
    await db('content_list_items').where({ id: items[3].id }).update({ status: 'removed' });
    await cms.syncRegistry();
    assert.equal(await db('content_list_items').where({ list_id: list.id }).whereNot('status', 'removed').count({ n: '*' }).then((r) => r[0].n), 3);
    const c = await helpers();
    assert.deepEqual(
      c.list('donate.ways.items').map((i) => i.fields.title),
      ['One-time gift', 'Monthly support', 'Sponsor a project'],
    );
  });
});

// Stored XSS defences. Plain text is always escaped; formatted text keeps a small
// allowlist of tags (p, strong, em, a[href], ul, ol, li, br); links pass safeHref,
// which refuses javascript:, data:, protocol-relative and backslash tricks; links off
// the site get rel="noopener". Tag and attribute names passed by templates are checked
// too, so a template bug cannot inject markup.
describe('rendering helpers (§8.2)', () => {
  test('text is escaped inside an element carrying data-cms-key', async () => {
    await publishText('home.hero.kicker', 'Rise & <care> "together" \'now\'');
    const c = await helpers();
    assert.equal(
      c.text('home.hero.kicker', { tag: 'p', attrs: { class: 'kick hi' } }),
      '<p data-cms-key="home.hero.kicker" class="kick hi">Rise &amp; &lt;care&gt; &quot;together&quot; &#39;now&#39;</p>',
    );
    assert.equal(c.value('home.hero.kicker'), 'Rise & <care> "together" \'now\'', 'value() is raw; EJS <%= %> escapes it');
    assert.throws(() => c.text('home.hero.kicker', { tag: 'p onclick=x' }), /Invalid tag/);
    assert.throws(() => c.text('home.hero.kicker', { attrs: { 'onclick="x"': 1 } }), /Invalid attribute/);
  });

  test('token values are escaped too', async () => {
    const c = await helpers();
    assert.equal(
      c.text('impact.results.as_of', { vars: { date: '<b>12</b>' } }),
      '<span data-cms-key="impact.results.as_of">As of &lt;b&gt;12&lt;/b&gt;</span>',
    );
    assert.equal(c.value('impact.results.as_of', { vars: { date: '3 March 2026' } }), 'As of 3 March 2026');
    assert.equal(c.value('impact.results.as_of'), 'As of {date}', 'an unfilled token stays visible');
  });

  test('formatted text keeps only p, strong, em, a[href], ul, ol, li, br', async () => {
    const id = await blockId('universities.how.body');
    // Stored unsanitized on purpose (as a seed or a direct database edit could), to
    // prove rendering sanitizes again instead of trusting the database.
    const [v] = await db('content_versions')
      .insert({
        block_id: id,
        version_no: 50,
        text_value:
          '<p style="color:red" onclick="x()">Hi <strong>bold</strong> <em>it</em><br><script>alert(1)</script>' +
          '<img src="x" onerror="alert(1)"><a href="javascript:alert(1)">js</a> <a href="//evil.example">pr</a> ' +
          '<a href="https://example.org/x" target="_blank" rel="opener">ext</a> <a href="/about" rel="nofollow">int</a></p>' +
          '<ul><li>one</li></ul><ol><li>two</li></ol><h2>Heading</h2><iframe src="https://example.org"></iframe>',
      })
      .returning('id');
    await db('content_blocks').where({ id }).update({ published_version_id: v.id, draft_version_id: v.id });
    const out = (await helpers()).rich('universities.how.body');
    assert.equal(
      out,
      '<div data-cms-key="universities.how.body"><p>Hi <strong>bold</strong> <em>it</em><br /><a>js</a> <a>pr</a> ' +
        '<a href="https://example.org/x" rel="noopener">ext</a> <a href="/about">int</a></p><ul><li>one</li></ul><ol><li>two</li></ol>Heading</div>',
    );
    assert.equal(cms.sanitizeRich('<a href="mailto:a@example.org">m</a>'), '<a href="mailto:a@example.org">m</a>');
  });

  test('links: safe destinations only, rel="noopener" outside the site', async () => {
    const c0 = await helpers();
    assert.equal(c0.link('accountability.data.privacy_link'), '<a href="/privacy" data-cms-key="accountability.data.privacy_link">Read our privacy policy</a>');
    await publishText('home.results.more_link', 'Elsewhere', { href: 'https://example.org/report' });
    const c = await helpers();
    assert.equal(c.link('home.results.more_link', { attrs: { class: 'button' } }), '<a href="https://example.org/report" rel="noopener" data-cms-key="home.results.more_link" class="button">Elsewhere</a>');
    assert.deepEqual(c.value('home.results.more_link'), { label: 'Elsewhere', href: 'https://example.org/report' });
    // A destination that is no longer acceptable renders as text, never as a link.
    const id = await blockId('forms.inquiry.privacy_link');
    const [v] = await db('content_versions').insert({ block_id: id, version_no: 9, text_value: 'Jobs', href: 'javascript:alert(1)' }).returning('id');
    await db('content_blocks').where({ id }).update({ published_version_id: v.id, draft_version_id: v.id });
    cms.clearCache();
    assert.equal((await helpers()).link('forms.inquiry.privacy_link'), '<span data-cms-key="forms.inquiry.privacy_link">Jobs</span>');
    // Browsers read "\" as "/", so "/\host" would be a link to another site.
    for (const bad of ['javascript:x', 'data:text/html,x', '//evil.example', '/\\evil.example', '/\\/evil.example', '\\\\evil.example', 'https:evil.example', 'java\tscript:x', 'ftp://x']) {
      assert.equal(cms.safeHref(bad), null, bad);
    }
    for (const good of ['/about', '#form', '?type=donor', 'https://example.org', 'mailto:a@example.org', 'tel:+6771234']) assert.equal(cms.safeHref(good), good, good);
    await assert.rejects(
      versions.saveDraft('content_block', await blockId('accountability.data.privacy_link'), { href: '/\\evil.example' }, { user: editor }),
      (e) => e.status === 422 && e.code === 'bad_link',
    );
  });

  test('formatted text: links that leave the site get rel="noopener" however they are written', () => {
    const cases = [
      ['<a href=" https://evil.example">a</a>', '<a href="https://evil.example" rel="noopener">a</a>'],
      ['<a href="http:evil.example">b</a>', '<a href="http:evil.example" rel="noopener">b</a>'],
      ['<a href="ht&#9;tps://evil.example">c</a>', '<a href="https://evil.example" rel="noopener">c</a>'],
      ['<a href="HTTPS://Up.example">d</a>', '<a href="HTTPS://Up.example" rel="noopener">d</a>'],
      ['<a href=" /about ">e</a>', '<a href="/about">e</a>'],
      ['<a href=" javascript:alert(1)">f</a>', '<a>f</a>'],
    ];
    for (const [input, expected] of cases) assert.equal(cms.sanitizeRich(input), expected, input);
    assert.doesNotMatch(cms.sanitizeRich('<a href="/\\evil.example">g</a>'), /href=/);
  });

  test('a token inside a formatted-text link is checked like a typed link', async () => {
    const id = await blockId('universities.how.body');
    await versions.saveDraft('content_block', id, { textValue: '<p>Read <a href="{link}">the report</a> by {name}.</p>' }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    const c = await helpers();
    const evil = c.rich('universities.how.body', { vars: { link: 'javascript:alert(document.domain)', name: '<b>x</b>' } });
    assert.equal(evil, '<div data-cms-key="universities.how.body"><p>Read <a>the report</a> by &lt;b&gt;x&lt;/b&gt;.</p></div>');
    assert.equal(
      c.rich('universities.how.body', { vars: { link: 'https://example.org/r?a=1&b=2', name: 'SRCA' } }),
      '<div data-cms-key="universities.how.body"><p>Read <a href="https://example.org/r?a=1&amp;b=2" rel="noopener">the report</a> by SRCA.</p></div>',
    );
    assert.equal(c.value('universities.how.body', { vars: { link: 'javascript:alert(1)', name: 'SRCA' } }), '<p>Read <a>the report</a> by SRCA.</p>');
  });

  test('the registry refuses an illustration without its size or description, and a text without a limit', async () => {
    const { blockSchema, listSchema } = await import('../../src/content/registry.js');
    const base = { key: 'test.section.thing', page: 'Test', section: 'Test', label: 'Test' };
    const ok = (b) => blockSchema.safeParse({ ...base, ...b }).success;
    const img = (d) => ({ type: 'image', default: d });
    assert.equal(ok(img({ src: '/img/canoe.svg', alt: 'A canoe on the water', width: 640, height: 360 })), true);
    assert.equal(ok(img({ src: '/img/canoe.svg', alt: 'A canoe on the water' })), false, 'no width and height');
    assert.equal(ok(img({ src: '/img/canoe.svg', width: 640, height: 360 })), false, 'meaningful but no alt');
    assert.equal(ok(img({ src: '/img/canoe.svg', width: 640, height: 360, decorative: true })), true, 'decorative needs no alt');
    assert.equal(ok(img({ src: 'https://cdn.example/canoe.png', alt: 'A canoe', width: 1, height: 1 })), false, 'self-hosted only');
    assert.equal(ok(img({ src: null })), true, 'no image yet');
    assert.equal(ok({ type: 'text', default: 'Hello' }), false, 'text needs maxLength');
    assert.equal(ok({ type: 'rich_text', default: '<p>Hello</p>' }), false, 'formatted text needs maxLength');
    assert.equal(ok({ type: 'text', default: 'Hello', maxLength: 10 }), true);
    assert.equal(blockSchema.parse({ ...base, type: 'link', default: { label: 'Go', href: '/' } }).maxLength, 80, 'links default to 80');
    assert.equal(ok({ type: 'link', default: { label: 'x'.repeat(81), href: '/' } }), false);
    const list = (field) => listSchema.safeParse({ key: 'test.things', page: 'Test', label: 'Things', fields: [{ name: 'f', label: 'F', ...field }] }).success;
    assert.equal(list({ type: 'text' }), false);
    assert.equal(list({ type: 'text', maxLength: 40 }), true);
  });

  test('every text, formatted-text and link block has a length limit, and saves respect it (§8.7)', async () => {
    for (const b of REGISTRY.filter((x) => x.type !== 'image')) assert.ok(b.maxLength > 0, b.key);
    for (const l of LISTS) for (const f of l.fields.filter((x) => x.type !== 'image')) assert.ok(f.maxLength > 0, `${l.key}.${f.name}`);
    const id = await blockId('home.featured.see_project');
    assert.equal((await db('content_blocks').where({ id }).first()).max_length, 30);
    await assert.rejects(
      versions.saveDraft('content_block', id, { textValue: 'x'.repeat(31) }, { user: editor }),
      (e) => e.status === 422 && e.code === 'too_long',
    );
  });

  test('unknown keys throw; list item fields resolve from the list declaration', async () => {
    const c = await helpers();
    assert.throws(() => c.text('nope.not.declared'), /not declared/);
    assert.throws(() => c.text('about.board.members.12.shoe_size'), /not declared/);
    assert.throws(() => c.text('about.history.body'), /is rich_text, not text/);
    assert.throws(() => c.list('about.board'), /not declared/);
    assert.equal(c.text('about.board.members.12.name'), '<span data-cms-key="about.board.members.12.name"></span>');
  });

  test('source() marks dynamic records for the editor', async () => {
    const c = await helpers();
    assert.equal(c.source('project', 12), ' data-cms-source="project:12"');
    assert.equal(c.source('pin', '"><x'), ' data-cms-source="pin:&quot;&gt;&lt;x"');
  });
});

// Images are served from /media/{id} with their size and dimensions (no layout shift).
// If the consent behind a photo of people is withdrawn, the block falls back to its
// last version whose picture is still usable, so the person disappears from the site
// at once without leaving a hole (§9.9).
describe('images', () => {
  test('img() points at /media/{id} with size, dimensions, lazy loading and alt', async () => {
    const item = await cms.addListItem('about.board.members', { values: { name: 'Example', role: 'Example role' }, status: 'published', user: editor });
    const key = `${item.key}.photo`;
    const id = await blockId(key);
    const media = await makeMedia({ width: 1600, height: 900 });
    await versions.saveDraft('content_block', id, { mediaId: media, altText: 'A water tank beside a school' }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    const c = await helpers();
    assert.equal(
      c.img(key),
      `<img src="/media/${media}?size=full" alt="A water tank beside a school" width="1600" height="900" loading="lazy" decoding="async" data-cms-key="${key}">`,
    );
    assert.match(c.img(key, { size: 'thumb' }), new RegExp(`src="/media/${media}\\?size=thumb" alt="A water tank beside a school" width="400" height="225"`));
    await versions.saveDraft('content_block', id, { decorative: true }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    assert.match((await helpers()).img(key), / alt="" /, 'decorative images have empty alt');
  });

  test('withdrawn consent: the image falls back to the previous usable version (§9.9)', async () => {
    const item = await cms.addListItem('about.board.members', { values: { name: 'Example 2', role: 'Example role' }, status: 'published', user: editor });
    const key = `${item.key}.photo`;
    const id = await blockId(key);
    const siteImage = await makeMedia();
    const photo = await makeMedia({ kind: 'field_photo', peopleInPhoto: 'yes' });
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Example consenter', relationship: 'self', subject_kind: 'adult', allows_photo: true, method: 'signed_paper', obtained_by: editor.id, obtained_at: db.fn.now(), is_example: true })
      .returning('id');
    await db('media_consents').insert({ media_id: photo, consent_record_id: consent.id });

    await versions.saveDraft('content_block', id, { mediaId: siteImage, altText: 'Earlier picture' }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    await versions.saveDraft('content_block', id, { mediaId: photo, altText: 'Newer picture' }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    assert.match((await helpers()).img(key), new RegExp(`/media/${photo}\\?size=full" alt="Newer picture"`));

    await db('consent_records').where({ id: consent.id }).update({ withdrawn_at: db.fn.now(), withdrawn_by: editor.id, withdrawal_reason: 'Asked to be removed' });
    cms.clearCache();
    const after = (await helpers()).img(key);
    assert.match(after, new RegExp(`/media/${siteImage}\\?size=full" alt="Earlier picture"`));
    assert.doesNotMatch(after, new RegExp(photo));
  });

  test('no image: nothing publicly, an empty slot to click in the editor', async () => {
    const item = await cms.addListItem('about.board.members', { values: { name: 'Example 3', role: 'Example role' }, status: 'published', user: editor });
    assert.equal((await helpers()).img(`${item.key}.photo`), '');
    assert.match((await asEditor()).img(`${item.key}.photo`), /<span data-cms-key="[^"]+" data-cms-part="list:about\.board\.members" data-cms-part-label="[^"]+" data-cms-type="image" data-cms-label="Photo" class="cms-empty-image">/);
  });
});

// A placeholder is a starting sentence that still needs SRCA's real words. Visitors see
// a neutral sentence (never brackets or TODO); the editor and Admin Home's checklist
// flag it as "Needs SRCA content" until the owner publishes their own text.
describe('placeholders (§8.8)', () => {
  test('publicly a neutral sentence, never brackets; in the editor a "Needs SRCA content" badge', async () => {
    const pub = (await helpers()).rich('about.legal.body');
    assert.equal(pub, '<div data-cms-key="about.legal.body" data-cms-placeholder><p>Details of SRCA’s legal status will be published here soon.</p></div>');
    assert.doesNotMatch(pub, /\[|Needs SRCA content/);
    const ed = (await asEditor()).rich('about.legal.body');
    assert.match(ed, /<span class="cms-badge cms-badge--placeholder">Needs SRCA content<\/span><\/div>$/);
    assert.match(ed, /data-cms-label="Legal status"/);
  });

  test('every placeholder default in the registry is a neutral sentence', () => {
    for (const b of REGISTRY.filter((x) => x.placeholder)) {
      const text = typeof b.default === 'string' ? b.default : b.default.label;
      assert.doesNotMatch(text, /[[\]]|TODO|TBD/i, b.key);
      assert.ok(text.replace(/<[^>]+>/g, '').trim().length > 10, b.key);
    }
  });

  test('a placeholder link shows as plain text publicly', async () => {
    await db('content_blocks').where({ key: 'home.results.more_link' }).update({ is_placeholder: true });
    cms.clearCache();
    assert.match((await helpers()).link('home.results.more_link'), /^<span data-cms-key="home.results.more_link" data-cms-placeholder>/);
    assert.match((await asEditor()).link('home.results.more_link'), /^<a href=.*Needs SRCA content/);
    await db('content_blocks').where({ key: 'home.results.more_link' }).update({ is_placeholder: false });
  });

  test('publishing the owner’s own words clears the placeholder', async () => {
    const id = await publishText('about.history.body', '<p>Our own history.</p>');
    assert.equal((await db('content_blocks').where({ id }).first()).is_placeholder, false);
    const ed = (await asEditor()).rich('about.history.body');
    assert.doesNotMatch(ed, /Needs SRCA content/);
    assert.doesNotMatch(ed, /data-cms-placeholder/);
    assert.ok(!(await cms.listNeedsContent()).some((r) => r.key === 'about.history.body'));
  });

  // The site shows the starting sentence again, so the editor badge and Admin Home's
  // checklist must come back with it (§8.8).
  test('restoring and republishing the starting sentence makes it a placeholder again', async () => {
    const key = 'about.legal.body';
    const id = await publishText(key, '<p>Real SRCA words.</p>');
    assert.equal((await db('content_blocks').where({ id }).first()).is_placeholder, false);

    const first = await db('content_versions').where({ block_id: id, version_no: 1 }).first('id');
    await versions.restore('content_block', first.id, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    assert.equal((await db('content_blocks').where({ id }).first()).is_placeholder, true);
    cms.clearCache();
    assert.match((await helpers()).rich(key), /data-cms-placeholder><p>Details of SRCA’s legal status will be published here soon\.<\/p>/);
    assert.match((await asEditor()).rich(key), /Needs SRCA content/);
    assert.ok((await cms.listNeedsContent()).some((r) => r.key === key));

    // An older starting sentence (written before the code's default changed) counts too.
    const older = '<p>An earlier starting sentence.</p>';
    const [{ max }] = await db('content_versions').where({ block_id: id }).max({ max: 'version_no' });
    const [old] = await db('content_versions')
      .insert({ block_id: id, version_no: max + 1, text_value: older, created_by: null, change_note: 'Starting text' })
      .returning('id');
    await versions.restore('content_block', old.id, { user: editor });
    await versions.publish('content_block', id, { user: editor });
    assert.equal((await db('content_blocks').where({ id }).first()).is_placeholder, true);

    // Words that only start like the placeholder are the owner's own.
    await publishText(key, '<p>Details of SRCA’s legal status will be published here soon. More.</p>');
    assert.equal((await db('content_blocks').where({ id }).first()).is_placeholder, false);

    // Leave the block as the other tests expect it: the starting sentence, live.
    const back = await db('content_versions').where({ block_id: id, version_no: 1 }).first('id');
    await versions.restore('content_block', back.id, { user: editor });
    await versions.publish('content_block', id, { user: editor });
  });

  test('a list’s empty-state placeholder stops counting once the list has an item', async () => {
    const needs = async () => (await cms.listNeedsContent()).map((r) => r.key);
    assert.ok((await needs()).includes('contact.people.empty'));
    await cms.addListItem('contact.people.items', { values: { name: 'Example', role: 'Example', email: 'a@example.org' }, status: 'published', user: editor });
    assert.ok(!(await needs()).includes('contact.people.empty'));
  });

  test('a placeholder no page declares any more (a renamed key) is not counted', async () => {
    const [orphan] = await db('content_blocks')
      .insert({ key: 'about.old_history.body', page: 'About', section: 'Our history', label: 'Old history', block_type: 'rich_text', is_placeholder: true })
      .returning('id');
    try {
      await cms.syncRegistry(); // keeps the row (and its history); only logs it
      assert.ok(await db('content_blocks').where({ id: orphan.id }).first());
      assert.ok(!(await cms.listNeedsContent()).some((r) => r.key === 'about.old_history.body'));
      assert.equal(cms.isDeclared('about.old_history.body'), false);
      assert.equal(cms.isDeclared('about.history.body'), true);
      assert.equal(cms.isDeclared('about.board.members.12.name'), true);
      assert.equal(cms.isDeclared('about.board.members.12.shoe_size'), false);
    } finally {
      await db('content_blocks').where({ id: orphan.id }).del();
    }
  });
});

// Three modes: public (visitors and signed-in staff without ?edit=1), edit (an editor
// with ?edit=1: drafts plus editing markup) and preview (a viewer with ?edit=1: drafts,
// no markup). A visitor cannot switch mode by query string. The 30 s cache serves
// visitors; edit mode always reads the database. If the database is down, visitors get
// the registry defaults instead of an error page.
describe('drafts, modes and the cache', () => {
  test('drafts show only in edit and preview, marked as drafts', async () => {
    const id = await blockId('accessibility.hero.intro');
    await versions.saveDraft('content_block', id, { textValue: 'A draft intro' }, { user: editor });
    const pub = await helpers();
    // The intro starts empty (pageBasics); the draft stays out of the public page.
    assert.equal(pub.text('accessibility.hero.intro'), '<span data-cms-key="accessibility.hero.intro"></span>');
    assert.equal(pub.draftsShown(), 0);

    const ed = await asEditor();
    assert.equal(ed.mode, 'edit');
    assert.equal(
      ed.text('accessibility.hero.intro'),
      '<span data-cms-key="accessibility.hero.intro" data-cms-draft data-cms-part="block:accessibility.hero.intro" data-cms-part-label="Introduction under the main heading" data-cms-part-section="Accessibility|Top of page" data-cms-type="text" data-cms-label="Introduction under the main heading">A draft intro<span class="cms-badge cms-badge--draft">Draft</span></span>',
    );
    assert.equal(ed.draftsShown(), 1);

    // A viewer may look at the editor but not edit: drafts, no editing markup.
    const pv = await helpers({ user: { id: viewer.id, roles: ['viewer'] }, query: { edit: '1' } });
    assert.equal(pv.mode, 'preview');
    assert.equal(pv.text('accessibility.hero.intro'), '<span data-cms-key="accessibility.hero.intro" data-cms-draft data-cms-part="block:accessibility.hero.intro" data-cms-part-label="Introduction under the main heading" data-cms-part-section="Accessibility|Top of page">A draft intro</span>');

    // Visitors cannot switch modes with the query string.
    assert.equal((await helpers({ query: { edit: '1', preview: '1' } })).mode, 'public');
    await versions.discardDraft('content_block', id);
  });

  test('draft list items appear only in edit mode', async () => {
    const item = await cms.addListItem('donate.ways.items', { values: { title: 'A draft way to give' }, user: editor });
    assert.ok(!(await helpers()).list('donate.ways.items').some((i) => i.id === item.id));
    const shown = (await asEditor()).list('donate.ways.items').find((i) => i.id === item.id);
    assert.equal(shown.isDraft, true);
    assert.equal(shown.fields.title, 'A draft way to give');
  });

  test('public pages are cached for 30 s; edit mode reads the database every time (HTTP)', async () => {
    const id = await blockId('universities.hero.title');
    const first = await request.get('/get-involved/universities').expect(200);
    assert.match(first.text, />University project board</);

    // Change the live text behind the cache's back, as another instance would.
    const [v] = await db('content_versions').insert({ block_id: id, version_no: 40, text_value: 'Changed elsewhere' }).returning('id');
    await db('content_blocks').where({ id }).update({ published_version_id: v.id, draft_version_id: v.id });

    const cachedPage = await request.get('/get-involved/universities').expect(200);
    assert.match(cachedPage.text, />University project board</, 'visitors get the cached copy');

    const a = agent();
    await signIn(a, editor);
    const editPage = await a.get('/get-involved/universities?edit=1').expect(200);
    assert.match(editPage.text, /data-cms-key="universities.hero.title"[^>]*>Changed elsewhere</, 'the editor bypasses the cache');
    assert.match(editPage.text, /data-cms-label="Main heading"/);
    const signedInPublic = await a.get('/get-involved/universities').expect(200);
    assert.doesNotMatch(signedInPublic.text, /data-cms-label=/, 'without ?edit=1 a signed-in editor sees the public page');

    cms.clearCache();
    const fresh = await request.get('/get-involved/universities').expect(200);
    assert.match(fresh.text, />Changed elsewhere</);
  });

  test('publishing through the service clears this instance’s cache', async () => {
    await request.get('/accessibility').expect(200); // warm the cache
    await publishText('accessibility.hero.title', 'Using this website');
    const page = await request.get('/accessibility').expect(200);
    assert.match(page.text, />Using this website</);
  });

  test('a publish inside a caller’s transaction clears the cache only after the commit', async () => {
    const id = await blockId('privacy.hero.title');
    await request.get('/privacy').expect(200);
    await db.transaction(async (trx) => {
      await versions.saveDraft('content_block', id, { textValue: 'Your privacy' }, { user: editor, trx });
      await versions.publish('content_block', id, { user: editor, trx });
      // Still uncommitted: a page view now must not see (or cache) the new text...
      const during = await request.get('/privacy').expect(200);
      assert.match(during.text, />Privacy policy</);
    });
    await new Promise((r) => setImmediate(r));
    // ...and once committed, the cache is gone so the next view does.
    const after = await request.get('/privacy').expect(200);
    assert.match(after.text, />Your privacy</);
  });

  test('if the database cannot be read, visitors get the last content instead of an error', async () => {
    await request.get('/contact').expect(200);
    cms.clearCache();
    const original = db.client.acquireConnection;
    db.client.acquireConnection = () => Promise.reject(new Error('simulated outage'));
    try {
      const c = await helpers();
      assert.match(c.text('contact.hero.title'), />Contact us</, 'falls back to the registry default');
      // The editor is told instead: editing against defaults would be editing blind.
      await assert.rejects(asEditor(), /simulated outage/);
    } finally {
      db.client.acquireConnection = original;
    }
    await assert.doesNotReject(helpers());
  });
});

// Retired keys must stay undeclared so the editor never offers words no page prints.
describe('blocks no page shows (LC-1)', () => {
  // These 35 keys left the public pages (DECISIONS §49) and their declarations were
  // removed, so the Website editor no longer offers them. Their database rows are kept
  // (the brief keeps existing data; §49 keeps retired words with their history); the app
  // only logs them at boot as no longer declared.
  const RETIRED = [
    'project.goals.heading',
    'project.goals.empty',
    'project.plan.heading',
    'project.plan.intro',
    'project.plan.empty',
    'project.plan.once_start',
    'project.plan.once_after',
    'project.plan.weekly',
    'project.plan.weekly_n',
    'project.plan.monthly',
    'project.plan.monthly_n',
    'project.plan.yearly',
    'project.plan.yearly_n',
    'project.plan.with',
    'project.plan.and',
    'project.plan.photo',
    'project.plan.photos',
    'project.plan.report',
    'project.checkins.heading',
    'project.checkins.due',
    'project.checkins.done',
    'project.checkins.overdue',
    'project.checkins.empty',
    'project.stories.heading',
    'project.business.heading',
    'project.business.link',
    'impact.results.how_we_count',
    'impact.results.definition_label',
    'impact.results.counting_rule_label',
    'impact.results.based_on',
    'impact.results.based_on_one',
    'universities.form.heading',
    'universities.form.intro',
    'about.facts.location_label',
    'about.facts.location',
  ];
  test('the retired keys are no longer declared, so the editor never offers them', () => {
    assert.equal(RETIRED.length, 35);
    for (const k of RETIRED) assert.equal(cms.isDeclared(k), false, `${k} is still declared`);
  });
});
