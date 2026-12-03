// The shared publishable-record service (§5.1, §8.5): save → publish → restore on more
// than one kind of record, version numbers under concurrent saves, discard, the
// publish guardrails (§8.7), optimistic locking (§9.5) and the audit trail (§15).
//
// How versions work: every publishable record (a website block, a project's public
// text, a map pin, a story, a business profile, a metric's wording) has a table of
// numbered versions and two pointers on the record, draft_version_id and
// published_version_id. Saving adds a version and moves the draft pointer; publishing
// moves the published pointer; nothing is ever rewritten, so history is complete.
// Set-up: one database through createTestApp, but the app's routes are not called:
// the tests call src/services/versions.js directly with two users from createUser
// (an editor and an admin), after syncRegistry() has created the seeded blocks.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';

const { db } = await createTestApp();
const versions = await import('../../src/services/versions.js');
const cms = await import('../../src/services/cms.js');

let editor;
let admin;

before(async () => {
  await cms.syncRegistry();
  editor = await createUser({ roles: ['editor'] });
  admin = await createUser({ roles: ['admin'] });
});

// Small readers: a seeded block's id by key, a record row, and its audit rows.
const blockId = async (key) => (await db('content_blocks').where({ key }).first('id')).id;
const record = (table, id) => db(table).where({ id }).first();
const audits = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');

async function makeProject(name = `Test project ${randomBytes(3).toString('hex')}`) {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug: `p-${randomBytes(4).toString('hex')}`,
      name,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').first('id')).id,
      province_id: province.id,
      area_label: 'Test area',
      start_date: '2026-01-05',
    })
    .returning('id');
  return p.id;
}

async function makeMedia({ kind = 'site_image', peopleInPhoto = 'none', reviewStatus = 'approved' } = {}) {
  const [m] = await db('media')
    .insert({
      kind,
      mime_type: 'image/jpeg',
      width: 1600,
      height: 900,
      byte_size: 1234,
      sha256: randomBytes(32).toString('hex'),
      people_in_photo: peopleInPhoto,
      review_status: reviewStatus,
    })
    .returning('id');
  return m.id;
}

// The full life of a record, on three kinds so the shared service is proven
// generic: save a draft (public unchanged), publish (pointers meet, audited with
// before and after), restore (copies an old version into a NEW draft) and publish.
describe('save → publish → restore', () => {
  test('a website block (content_blocks)', async () => {
    const id = await blockId('about.hero.title');
    const original = await versions.getLive('content_block', id);
    assert.equal(original.versionNo, 1);
    assert.equal(original.textValue, 'About SRCA');

    const saved = await versions.saveDraft('content_block', id, { textValue: 'Who we are' }, { user: editor, changeNote: 'Shorter heading' });
    assert.equal(saved.created, true);
    assert.equal(saved.version.versionNo, 2);
    assert.equal(saved.record.hasUnpublishedChanges, true);
    // The public still sees version 1 until someone publishes.
    assert.equal((await versions.getLive('content_block', id)).textValue, 'About SRCA');
    assert.equal((await versions.getDraft('content_block', id)).textValue, 'Who we are');

    const pub = await versions.publish('content_block', id, { user: editor });
    assert.equal(pub.changed, true);
    const row = await record('content_blocks', id);
    assert.equal(row.published_version_id, saved.version.id);
    assert.equal(row.draft_version_id, saved.version.id, 'after publishing, draft and live point at the same version');
    assert.equal(row.published_by, editor.id);
    assert.ok(row.published_at instanceof Date);
    assert.equal(await versions.getDraft('content_block', id), null);

    const [entry] = await audits('content.publish', id);
    assert.equal(entry.actor_user_id, editor.id);
    assert.equal(entry.entity_type, 'content_block');
    assert.equal(entry.before.textValue, 'About SRCA');
    assert.equal(entry.after.textValue, 'Who we are');

    // Restore copies version 1 into a NEW version (3); nothing is rewritten.
    const restored = await versions.restore('content_block', original.id, { user: admin });
    assert.equal(restored.created, true);
    assert.equal(restored.restoredFrom, 1);
    assert.equal(restored.version.versionNo, 3);
    assert.equal(restored.version.textValue, 'About SRCA');
    assert.equal(restored.version.changeNote, 'Restored version 1');
    assert.equal((await versions.getLive('content_block', id)).textValue, 'Who we are', 'restoring makes a draft, not a live change');
    assert.equal((await audits('content.restore', id)).length, 1);

    await versions.publish('content_block', id, { user: admin });
    assert.equal((await versions.getLive('content_block', id)).textValue, 'About SRCA');

    const history = await versions.listVersions('content_block', id);
    assert.deepEqual(history.map((v) => v.versionNo), [3, 2, 1]);
    assert.equal(history[0].isLive, true);
    assert.equal(history[0].createdByName, admin.displayName);
    assert.equal(history[1].changeNote, 'Shorter heading');
    assert.equal(history[1].createdByName, editor.displayName);
    assert.equal(history[2].createdBy, null, 'version 1 came from the registry, not a person');
    assert.equal(history.some((v) => v.isDraft), false);
  });

  test('a project’s public text (projects), starting with no version at all', async () => {
    const id = await makeProject();
    assert.equal(await versions.getLive('project', id), null);

    const v1 = await versions.saveDraft('project', id, { summary: 'First summary', goals: 'Build a tank' }, { user: editor });
    assert.equal(v1.version.versionNo, 1);
    await versions.publish('project', id, { user: editor });

    // A partial save keeps the other fields from the working copy.
    const v2 = await versions.saveDraft('project', id, { summary: 'Second summary' }, { user: editor });
    assert.equal(v2.version.versionNo, 2);
    assert.equal(v2.version.goals, 'Build a tank');
    await versions.publish('project', id, { user: editor });
    assert.equal((await versions.getLive('project', id)).summary, 'Second summary');

    const r = await versions.restore('project', v1.version.id, { user: admin });
    assert.equal(r.version.versionNo, 3);
    await versions.publish('project', id, { user: admin });
    const live = await versions.getLive('project', id);
    assert.equal(live.summary, 'First summary');
    assert.equal(live.goals, 'Build a tank');

    const published = await audits('project.publish', id);
    assert.equal(published.length, 3);
    assert.equal(published[0].before, null, 'the first publish had nothing live before it');
    assert.equal(published[2].after.summary, 'First summary');
    assert.equal((await record('projects', id)).published_by, admin.id);
  });

  test('a map pin (map_pins): numbers come back as numbers, merged across saves', async () => {
    const projectId = await makeProject();
    const [pin] = await db('map_pins').insert({ project_id: projectId, tour_order: 99 }).returning('id');
    const v1 = await versions.saveDraft('map_pin', pin.id, { cardText: 'Two short sentences.', artKey: 'tank' }, { user: editor });
    assert.equal(v1.version.span, 330, 'span starts at the §5.2 default');
    const v2 = await versions.saveDraft('map_pin', pin.id, { span: '450' }, { user: editor });
    assert.equal(v2.version.span, 450);
    assert.equal(v2.version.cardText, 'Two short sentences.');
    await versions.publish('map_pin', pin.id, { user: editor });
    assert.equal((await audits('pin.publish', pin.id)).length, 1);
  });
});

// Version numbers come from a per-record lock, so parallel saves (two editors, or
// autosave and a click) never get the same number.
describe('version numbers', () => {
  test('ten concurrent saves on one record get ten different, consecutive numbers', async () => {
    const id = await blockId('accessibility.hero.intro');
    const texts = Array.from({ length: 10 }, (_, i) => `Concurrent save ${i}`);
    const results = await Promise.all(texts.map((t) => versions.saveDraft('content_block', id, { textValue: t }, { user: editor })));
    const numbers = results.map((r) => r.version.versionNo).sort((a, b) => a - b);
    assert.deepEqual(numbers, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const rows = await db('content_versions').where({ block_id: id }).pluck('version_no');
    assert.equal(new Set(rows).size, rows.length, 'no duplicate version_no in the table');
    // The record points at whichever save committed last.
    const row = await record('content_blocks', id);
    const last = results.find((r) => r.version.versionNo === 11).version.id;
    assert.equal(row.draft_version_id, last);
  });

  test('concurrent saves on two different kinds do not interfere', async () => {
    const projectId = await makeProject();
    const blk = await blockId('contact.hero.intro');
    const runs = [];
    for (let i = 0; i < 5; i += 1) {
      runs.push(versions.saveDraft('project', projectId, { summary: `S${i}` }, { user: editor }));
      runs.push(versions.saveDraft('content_block', blk, { textValue: `T${i}` }, { user: editor }));
    }
    await Promise.all(runs);
    assert.deepEqual(await db('project_versions').where({ project_id: projectId }).orderBy('version_no').pluck('version_no'), [1, 2, 3, 4, 5]);
    assert.deepEqual(await db('content_versions').where({ block_id: blk }).orderBy('version_no').pluck('version_no'), [1, 2, 3, 4, 5, 6]);
  });
});

// Drafts that add nothing are not saved, and a discarded draft stays in history so
// it can still be restored.
describe('drafts', () => {
  test('saving what is already saved creates no new version', async () => {
    const id = await blockId('donate.hero.intro');
    const a = await versions.saveDraft('content_block', id, { textValue: 'Autosaved text' }, { user: editor });
    const b = await versions.saveDraft('content_block', id, { textValue: 'Autosaved text' }, { user: editor });
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(b.version.id, a.version.id);
  });

  test('typing back exactly what is live drops the pending draft', async () => {
    const id = await blockId('universities.hero.intro');
    const live = await versions.getLive('content_block', id);
    await versions.saveDraft('content_block', id, { textValue: 'Something else' }, { user: editor });
    const back = await versions.saveDraft('content_block', id, { textValue: live.textValue }, { user: editor });
    assert.equal(back.created, false);
    assert.equal(back.record.hasUnpublishedChanges, false);
    assert.equal(await versions.getDraft('content_block', id), null);
  });

  test('discard returns to the live version and keeps the discarded one in history', async () => {
    const id = await blockId('privacy.hero.intro');
    const saved = await versions.saveDraft('content_block', id, { textValue: 'To be discarded' }, { user: editor });
    const out = await versions.discardDraft('content_block', id);
    assert.equal(out.changed, true);
    assert.equal(out.record.hasUnpublishedChanges, false);
    assert.equal(await versions.getDraft('content_block', id), null);
    const history = await versions.listVersions('content_block', id);
    assert.ok(history.some((v) => v.id === saved.version.id), 'still restorable');
    assert.equal((await versions.discardDraft('content_block', id)).changed, false, 'nothing left to discard');
    assert.equal((await versions.publish('content_block', id, { user: editor })).changed, false, 'nothing to publish');
  });

  test('hasPendingDraft and pendingDraftSql agree on every pointer combination', async () => {
    assert.equal(versions.hasPendingDraft({ draft_version_id: null, published_version_id: null }), false);
    assert.equal(versions.hasPendingDraft({ draft_version_id: 5, published_version_id: 5 }), false);
    assert.equal(versions.hasPendingDraft({ draft_version_id: 6, published_version_id: 5 }), true);
    assert.equal(versions.hasPendingDraft({ draftVersionId: 6, publishedVersionId: null }), true);
    assert.equal(versions.hasPendingDraft({ draft_version_id: null, published_version_id: 5 }), false);
    const { rows } = await db.raw(
      `select d, p, ${versions.pendingDraftSql('x')} as pending
         from (values (null::int, null::int), (5, 5), (6, 5), (6, null), (null, 5)) as x(draft_version_id, published_version_id),
         lateral (select x.draft_version_id as d, x.published_version_id as p) y`,
    );
    for (const r of rows) assert.equal(r.pending, versions.hasPendingDraft({ draft_version_id: r.d, published_version_id: r.p }));
  });
});

// The publish guardrails: an empty required block, over-long text, unsafe HTML or
// links, an image without a description, or a photo the public may not see are
// refused before anything goes live.
describe('guardrails (§8.7)', () => {
  test('a required block cannot be published empty', async () => {
    const id = await blockId('contact.hero.title');
    await versions.saveDraft('content_block', id, { textValue: '   ' }, { user: editor });
    await assert.rejects(versions.publish('content_block', id, { user: editor }), { status: 422, code: 'required_empty' });
    assert.equal((await versions.getLive('content_block', id)).textValue, 'Contact us', 'nothing changed publicly');
    await versions.discardDraft('content_block', id);
  });

  test('text longer than the block allows is refused on save', async () => {
    const id = await blockId('about.hero.title'); // maxLength 90
    await assert.rejects(versions.saveDraft('content_block', id, { textValue: 'x'.repeat(91) }, { user: editor }), { status: 422, code: 'too_long' });
  });

  test('formatted text is sanitized when saved', async () => {
    const id = await blockId('about.history.body');
    const saved = await versions.saveDraft(
      'content_block',
      id,
      { textValue: '<p onclick="x()">Hello <script>alert(1)</script><a href="javascript:alert(1)">bad</a> <a href="https://example.org" target="_blank">ok</a></p><h1>Big</h1>' },
      { user: editor },
    );
    assert.equal(saved.version.textValue, '<p>Hello <a>bad</a> <a href="https://example.org" rel="noopener">ok</a></p>Big');
    await versions.discardDraft('content_block', id);
  });

  test('a link must go somewhere safe', async () => {
    const id = await blockId('home.results.more_link');
    await assert.rejects(
      versions.saveDraft('content_block', id, { textValue: 'Click', href: 'javascript:alert(1)' }, { user: editor }),
      { status: 422, code: 'bad_link' },
    );
    const ok = await versions.saveDraft('content_block', id, { textValue: 'Our results', href: '/about/impact#results' }, { user: editor });
    assert.equal(ok.version.href, '/about/impact#results');
    await versions.discardDraft('content_block', id);
  });

  test('an image needs a description unless decorative, and must be publicly usable', async () => {
    const item = await cms.addListItem('about.board.members', { values: { name: 'Example person', role: 'Example role' }, user: editor });
    const id = await blockId(`${item.key}.photo`);
    const usable = await makeMedia();
    const noConsent = await makeMedia({ kind: 'field_photo', peopleInPhoto: 'yes' });

    await versions.saveDraft('content_block', id, { mediaId: usable }, { user: editor });
    await assert.rejects(versions.publish('content_block', id, { user: editor }), { status: 422, code: 'missing_alt' });
    await versions.saveDraft('content_block', id, { decorative: true }, { user: editor });
    assert.equal((await versions.publish('content_block', id, { user: editor })).changed, true);

    await versions.saveDraft('content_block', id, { mediaId: noConsent, decorative: false, altText: 'People at a water tank' }, { user: editor });
    await assert.rejects(versions.publish('content_block', id, { user: editor }), { status: 422, code: 'media_not_usable' });
    assert.equal((await versions.getLive('content_block', id)).mediaId, usable);
  });

  test('an illustration from the code marked meaningful needs a description too', async () => {
    // No page declares an illustration yet (phase 4 adds them), so a declaration is put
    // in the registry map for this test only.
    const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
    const key = 'test.illustration.image';
    REGISTRY_BY_KEY.set(key, { key, type: 'image', default: { src: '/img/canoe.svg', alt: '', width: 640, height: 360, decorative: true } });
    try {
      const [block] = await db('content_blocks').insert({ key, page: 'Test', section: 'Test', label: 'Test picture', block_type: 'image' }).returning('id');
      await versions.saveDraft('content_block', block.id, { decorative: false }, { user: editor });
      await assert.rejects(versions.publish('content_block', block.id, { user: editor }), { status: 422, code: 'missing_alt' });
      await versions.saveDraft('content_block', block.id, { altText: 'A canoe on the water' }, { user: editor });
      assert.equal((await versions.publish('content_block', block.id, { user: editor })).changed, true);

      // A list item's photo field has no illustration: nothing is shown, so nothing to describe.
      const item = await cms.addListItem('about.board.members', { values: { name: 'Example person', role: 'Example role' }, user: editor });
      const photo = await blockId(`${item.key}.photo`);
      await versions.saveDraft('content_block', photo, { decorative: false, altText: 'x' }, { user: editor });
      await versions.saveDraft('content_block', photo, { altText: '' }, { user: editor });
      assert.equal((await versions.publish('content_block', photo, { user: editor })).changed, true);
    } finally {
      REGISTRY_BY_KEY.delete(key);
    }
  });

  test('fields of another type are cleared, unknown fields are refused', async () => {
    const id = await blockId('get_involved.hero.intro');
    const saved = await versions.saveDraft('content_block', id, { textValue: 'Hi', href: 'https://example.org' }, { user: editor });
    assert.equal(saved.version.href, null, 'a text block keeps no destination');
    await assert.rejects(versions.saveDraft('content_block', id, { text: 'typo' }, { user: editor }), { name: 'ZodError' });
    await versions.discardDraft('content_block', id);
  });
});

// Optimistic locking: a save names the updated_at it started from; if someone
// saved since, the save answers 409 instead of overwriting their work.
describe('records and locking', () => {
  test('a save on top of someone else’s change is refused (optimistic lock)', async () => {
    const projectId = await makeProject();
    const [pin] = await db('map_pins').insert({ project_id: projectId, tour_order: 98 }).returning(['id', 'updated_at']);
    const first = await versions.saveDraft('map_pin', pin.id, { cardText: 'First.', artKey: 'house' }, { user: editor, expectedUpdatedAt: pin.updated_at });
    await assert.rejects(
      versions.saveDraft('map_pin', pin.id, { cardText: 'Stale.' }, { user: admin, expectedUpdatedAt: pin.updated_at }),
      { status: 409, code: 'stale_update', message: 'Someone else changed this pin. Reload to see their version.' },
    );
    const ok = await versions.saveDraft('map_pin', pin.id, { cardText: 'Fresh.' }, { user: admin, expectedUpdatedAt: first.record.updatedAt });
    assert.equal(ok.version.cardText, 'Fresh.');
  });

  test('a removed pin, a missing record and a malformed id are all "not found"', async () => {
    const projectId = await makeProject();
    const [pin] = await db('map_pins').insert({ project_id: projectId, tour_order: 97, deleted_at: db.fn.now() }).returning('id');
    await assert.rejects(versions.saveDraft('map_pin', pin.id, { cardText: 'x', artKey: 'tank' }), {
      status: 404,
      message: 'That pin was removed elsewhere.',
    });
    await assert.rejects(versions.publish('project', 999999), { status: 404 });
    await assert.rejects(versions.saveDraft('story', 'not-a-uuid', { title: 'x', body: 'y' }), { status: 404 });
    await assert.rejects(versions.restore('project', 999999), { status: 404 });
    await assert.rejects(versions.saveDraft('nonsense', 1, {}), /Unknown publishable kind/);
  });

  test('a story (uuid key) round-trips too', async () => {
    const projectId = await makeProject();
    const [consent] = await db('consent_records')
      .insert({
        consenter_name: 'Example consenter',
        relationship: 'self',
        subject_kind: 'adult',
        allows_story: true,
        method: 'signed_paper',
        obtained_by: editor.id,
        obtained_at: db.fn.now(),
        is_example: true,
      })
      .returning('id');
    const storyId = randomUUID();
    await db('stories').insert({ id: storyId, project_id: projectId, consent_record_id: consent.id, is_example: true });
    await assert.rejects(versions.saveDraft('story', storyId, { title: 'Only a title' }), { name: 'ZodError' }, 'body is required');
    const v = await versions.saveDraft('story', storyId, { title: 'A new tank', body: 'Example story text.' }, { user: editor });
    await versions.publish('story', storyId, { user: editor });
    assert.equal((await versions.getLive('story', storyId)).id, v.version.id);
    assert.equal((await audits('story.publish', storyId)).length, 1);
  });

  test('KINDS describes every publishable table', () => {
    assert.deepEqual(Object.keys(versions.KINDS).sort(), ['business_profile', 'content_block', 'map_pin', 'metric_definition', 'project', 'story']);
    assert.equal(versions.KINDS.metric_definition.versionsTable, 'metric_definition_versions');
  });

  test('seeded metric text can be edited and published like everything else', async () => {
    const metric = await db('metric_definitions').where({ key: 'people_served' }).first('id');
    const before = await versions.getLive('metric_definition', metric.id);
    assert.ok(before, 'the seed publishes version 1');
    await versions.saveDraft('metric_definition', metric.id, { label: 'People served (edited)' }, { user: admin });
    await versions.publish('metric_definition', metric.id, { user: admin });
    const after = await versions.getLive('metric_definition', metric.id);
    assert.equal(after.label, 'People served (edited)');
    assert.equal(after.definitionText, before.definitionText);
    assert.equal(after.versionNo, before.versionNo + 1);
  });
});
