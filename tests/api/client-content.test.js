// The client-content step (scripts/load-client-content.mjs, TEAM_INPUTS.md §4a): SRCA's
// own text published as new CMS versions through the owner's services (About's mission
// and history edited for one voice, DECISIONS §48), no one added to the board list (the
// founders have their own section on About), and SRCA's photos in the media library as
// usable website images. Run against this file's throwaway database with a small content
// folder made here: two tiny JPEGs with no metadata (and their thumbnails) plus a
// photos.json that also lists an internal photo and the founders' portrait, which must
// be skipped without their files ever being read.

// Why the loader exists: SRCA's real words and photos arrive after the site is built.
// The loader publishes them through the same services the editor uses (so they get
// versions, audit rows and the placeholder flag cleared), and it must never trample
// what the owner has already written or is still writing.
//
// Set-up: one database (plain seed, CMS registry synced as at boot). The before() hook
// writes a temporary content folder under the OS temp directory (removed in after())
// holding two generated JPEGs from tests/fixtures/make-fixtures.mjs. The loader's main()
// is imported and called directly, with its log silenced or captured; the last test
// runs the real script as a child process against this file's database.
//
// The tests run in order and build on each other: dry run, then --apply, then a
// second --apply that changes nothing, then the owner's own edits and how later runs
// respect them. Reading one test alone, check what the tests above it left behind.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';
import { makeJpeg } from '../fixtures/make-fixtures.mjs';

const { request, db, dbName } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const website = await import('../../src/services/approvals-website.js');
const media = await import('../../src/services/media.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { SEED } = await import('../../src/content/pages/_page.js');
const { main } = await import('../../scripts/load-client-content.mjs');
const content = await import('../../scripts/client-content/content.js');

const LABEL = 'command line (client content)';
const FOUNDED = 'Solomon Rise & Care Association (SRCA) is a nonprofit charitable association in the Solomon Islands, established in 2025.';
const quiet = () => {};
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// What the database holds for a block: formatted text is sanitised on save, so the
// comparison is against the sanitised form.
const stored = (b) => (b.type === 'rich_text' ? cms.sanitizeRich(b.value) : b.value);
const blockOf = (key) => content.BLOCKS.find((b) => b.key === key);
// Formatted text reduced to plain words, for comparing meaning rather than markup.
const plain = (html) =>
  String(html ?? '')
    .replace(/<\/(p|li)>|<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** The keys that start as "needs SRCA content" placeholders (§8.8) and that SRCA's text fills.
 *  contact.details.body and global.footer.email start with the team's text instead
 *  (DECISIONS §45), so they are not placeholders. */
const PLACEHOLDER_KEYS = [
  'about.history.body',
  'about.legal.body',
  'accountability.governance.body',
  'our_work.education.goals.body',
  'our_work.basic_needs.goals.body',
];

let dir;
let admin;
let editor;
const photo = {};
let partnersBefore;

/** A content folder with photos.json and the given photos (and thumbnails). */
function contentFolder(prefix, photos, extraEntries = []) {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  mkdirSync(path.join(d, 'photos', 'thumbs'), { recursive: true });
  for (const p of photos) {
    writeFileSync(path.join(d, 'photos', p.file), p.data);
    writeFileSync(path.join(d, 'photos', 'thumbs', p.file), p.thumb);
  }
  const entry = (p) => ({ file: p.file, pillar: 'basic_needs', credit: content.PHOTO_CREDIT, consents: [], note: null, recommended_for_website: true, sha256: sha256(p.data), ...p.entry });
  writeFileSync(path.join(d, 'photos', 'photos.json'), JSON.stringify([...photos.map(entry), ...extraEntries], null, 1));
  return d;
}

before(async () => {
  await cms.syncRegistry(); // what the app does when it starts
  admin = await createUser({ roles: ['admin'] });
  editor = await createUser({ roles: ['editor'] });
  partnersBefore = Number((await db('crm_records').where({ show_as_partner: true }).count({ n: '*' }).first()).n);

  photo.tank = {
    file: 'a-tank.jpg',
    data: makeJpeg({ width: 800, height: 600, seed: 701 }),
    thumb: makeJpeg({ width: 400, height: 300, seed: 701 }),
    entry: { people_in_photo: 'none', alt_text: 'A new water tank beside a house.', caption: 'A new water tank' },
  };
  photo.crew = {
    file: 'b-crew.jpg',
    data: makeJpeg({ width: 600, height: 800, seed: 702 }),
    thumb: makeJpeg({ width: 300, height: 400, seed: 702 }),
    entry: { people_in_photo: 'yes', alt_text: 'Four crew members beside a new tank.', caption: 'The crew' },
  };
  const skipped = { pillar: 'basic_needs', credit: content.PHOTO_CREDIT, consents: [] };
  dir = contentFolder('srca-client-content-', [photo.tank, photo.crew], [
    // Never read: these files do not exist.
    { ...skipped, file: 'c-office.jpg', pillar: 'internal', people_in_photo: 'yes', alt_text: 'An office.', caption: null, recommended_for_website: false, note: 'internal' },
    { ...skipped, file: '42-founders-portrait.jpg', people_in_photo: 'yes', alt_text: 'The founders.', caption: 'Founders', recommended_for_website: true, note: null },
  ]);
});

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const run = (...args) => main([...args, '--content-dir', dir], { log: quiet });

// Counts and block pointers before and after a run: equal snapshots prove a run wrote
// nothing at all (no version, audit row, media row or list item).
async function snapshot() {
  const count = async (table) => Number((await db(table).count({ n: '*' }).first()).n);
  return {
    versions: await count('content_versions'),
    audit: await count('audit_log'),
    media: await count('media'),
    items: await count('content_list_items'),
    blocks: await db('content_blocks').orderBy('id').select('id', 'published_version_id', 'draft_version_id', 'is_placeholder'),
  };
}

// A block's row and its live (published) version.
async function liveOf(key) {
  const row = await db('content_blocks').where({ key }).first();
  const live = await db('content_versions').where({ id: row.published_version_id }).first();
  return { row, live };
}

/** The owner publishes `text` on a block, as in the editor. */
async function ownerPublishes(key, text) {
  await website.saveBlock(key, { textValue: text }, { user: admin });
  await website.publishChanges({ keys: [key] }, { user: admin });
}

describe('client content loader', () => {
  test('the content fits the registry: every block exists with the same type and within its length', () => {
    for (const b of content.BLOCKS) {
      const decl = REGISTRY_BY_KEY.get(b.key);
      assert.ok(decl, `${b.key} is declared`);
      assert.equal(decl.type, b.type, b.key);
      const length = b.type === 'rich_text' ? cms.richTextLength(stored(b)) : b.value.length;
      assert.ok(length <= decl.maxLength, `${b.key}: ${length} > ${decl.maxLength}`);
      assert.equal(plain(stored(b)), plain(b.value), `${b.key}: sanitising keeps every word`);
      assert.ok(content.isLoaderNote(b.note), `${b.key}: its change note marks it as the loader's`);
    }
    // "Where the money goes" and the job-creation goals stay placeholders: not in the content.
    const keys = content.BLOCKS.map((b) => b.key);
    assert.ok(!keys.includes('accountability.money.body'));
    assert.ok(!keys.includes('our_work.jobs.goals.body'));
    // The team chose the deck's staff count (110) for About.
    assert.equal(blockOf('about.team.size').value, 'About 110 people work with SRCA.');
    // No page introduction is set: the team wants every page's introduction empty
    // (e40c5a9), so the pillar pages keep their empty default.
    assert.ok(!keys.some((k) => k.endsWith('.hero.intro')), 'no hero introduction is published');
  });

  test('--help and --list-files need no database, and bad options are refused', async () => {
    const lines = [];
    const r = await main(['--help'], { log: (l) => lines.push(l) });
    assert.equal(r.help, true);
    assert.match(lines.join('\n'), /--apply/);
    assert.match(lines.join('\n'), /--overwrite-edits/);
    await assert.rejects(main(['--publish-everything'], { log: quiet }), /Unknown option/);
    await assert.rejects(main(['--text-only', '--photos-only'], { log: quiet }), /not both/);
    await assert.rejects(main(['--list-files', '--apply', '--content-dir', dir], { log: quiet }), /--list-files only prints/);

    // Only what a run reads: photos.json and the photos it loads with their thumbnails.
    const files = [];
    const listed = await main(['--list-files', '--content-dir', dir], { log: (l) => files.push(l) });
    const want = ['photos/photos.json', 'photos/a-tank.jpg', 'photos/thumbs/a-tank.jpg', 'photos/b-crew.jpg', 'photos/thumbs/b-crew.jpg'];
    assert.deepEqual(files, want);
    assert.deepEqual(listed.files, want);
  });

  test('--list-files refuses a photos.json that names a photo to load the folder lacks', async () => {
    const d = contentFolder('srca-client-list-', [], [{ file: 'd-gone.jpg', pillar: 'basic_needs', people_in_photo: 'none', alt_text: 'Gone.', recommended_for_website: true }]);
    try {
      await assert.rejects(main(['--list-files', '--content-dir', d], { log: quiet }), /d-gone\.jpg/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('a dry run lists every change and changes nothing', async () => {
    const before = await snapshot();
    const lines = [];
    const r = await main(['--content-dir', dir], { log: (l) => lines.push(l) });
    assert.deepEqual(await snapshot(), before);

    assert.equal(r.apply, false);
    assert.equal(r.needsAttention, false);
    assert.deepEqual(
      r.blocks.map((b) => [b.key, b.action]),
      content.BLOCKS.map((b) => [b.key, 'publish']),
    );
    // The founders have their own section on About, so the list gets no one, and the
    // plan says so rather than printing an empty heading.
    assert.deepEqual(r.board, []);
    assert.deepEqual(
      r.photos.map((p) => [p.file, p.action]),
      [
        ['a-tank.jpg', 'add'],
        ['b-crew.jpg', 'add'],
        ['c-office.jpg', 'skip'],
        ['42-founders-portrait.jpg', 'skip'],
      ],
    );
    const out = lines.join('\n');
    assert.match(out, /DRY RUN/);
    assert.ok(out.includes('Board and leadership members (about.board.members): none, the founders are on About › Our founders'), 'the plan says the board list gets no one');
    assert.match(r.photos.find((p) => p.file === '42-founders-portrait.jpg').reason, /About uses the founders’ own photos/);
    for (const b of content.BLOCKS) assert.ok(out.includes(b.key), `the plan names ${b.key}`);
    assert.match(out, /\[needs-content placeholder\]/);
    for (const h of content.HELD_BACK) assert.ok(out.includes(h.what), 'the plan lists what is held back');

    for (const key of PLACEHOLDER_KEYS) assert.equal((await liveOf(key)).row.is_placeholder, true, `${key} starts as a placeholder`);
  });

  test('--apply publishes a new version of each block, audited as the command line', async () => {
    const before = new Map();
    for (const b of content.BLOCKS) before.set(b.key, await liveOf(b.key));

    const r = await run('--apply');
    assert.equal(r.needsAttention, false);
    assert.ok(r.blocks.every((b) => b.action === 'published'));

    for (const b of content.BLOCKS) {
      const { row, live } = await liveOf(b.key);
      const was = before.get(b.key);
      assert.equal(live.text_value, stored(b), `${b.key} shows its new text`);
      assert.notEqual(live.id, was.live.id, `${b.key} has a new version`);
      assert.equal(live.version_no, was.live.version_no + 1);
      assert.equal(live.change_note, b.note);
      assert.equal(live.created_by, null, 'no staff account wrote it');
      assert.equal(row.draft_version_id, row.published_version_id, 'nothing left pending');
      assert.equal(row.is_placeholder, false, `${b.key} no longer counts as needing content`);
      const entry = await db('audit_log').where({ action: 'content.publish', entity_type: 'content_block', entity_id: String(row.id) }).orderBy('id', 'desc').first();
      assert.equal(entry.actor_label, LABEL);
      assert.equal(entry.actor_user_id, null);
      assert.equal(entry.before.versionId, was.live.id);
      assert.equal(entry.after.versionId, live.id);
      assert.equal(entry.after.textValue, stored(b));
    }

    const stillNeeded = (await cms.listNeedsContent()).map((r) => r.key);
    for (const key of [...PLACEHOLDER_KEYS, 'about.board.empty']) assert.ok(!stillNeeded.includes(key), `${key} left the checklist`);
    assert.ok(stillNeeded.includes('accountability.money.body'), '"Where the money goes" still needs SRCA content');
    assert.ok(stillNeeded.includes('our_work.jobs.goals.body'), 'job-creation goals still need SRCA content');
  });

  test('SRCA’s words are published, edited for one consistent voice', async () => {
    const text = async (key) => plain((await liveOf(key)).live.text_value);
    // About is edited for one consistent voice (user request, 2026-12-01): the vision
    // leads Our mission, and Our history tells the founding story without repeating it.
    assert.equal(
      await text('about.mission.body'),
      'Solomon Rise & Care Association (SRCA) uplifts families in the Solomon Islands by bridging the gap between need and opportunity, so they can live with dignity, faith, and self-reliance. Together, we rise with dignity, care with compassion, and strengthen communities through faith, service, and self-reliance.',
    );
    const history = await text('about.history.body');
    assert.ok(history.startsWith('Corey and Janis Lindley founded SRCA in 2025, with the support of local Solomon Islanders.'), history.slice(0, 200));
    assert.ok(SEED.mission.includes('established in 2025.'), 'the founding year is the spec’s own');
    assert.ok(history.endsWith('and they enjoy running, horse riding, golf, and spending time with their family.'));
    assert.equal(await text('about.legal.body'), 'Registered under the Charitable Trust Act (CT 134 of 2026).');
    const governance = await text('accountability.governance.body');
    // A bold label (on its own line on the page) and a full sentence, like every such list on the site (user request, 2026-12-01).
    assert.ok(governance.includes('Funding SRCA is funded mainly by the generosity of the Lindley family of the United States, with support from other donors and possible Church grants.'));
    assert.ok(governance.includes('Reporting SRCA keeps cash-based accounts and reports to its donors and the authorities every month.'));
    const contact = (await liveOf('contact.details.body')).live.text_value;
    assert.ok(plain(contact).includes('Unit F, ACE Compound, Kukum Highway, Honiara, Solomon Islands'));
    assert.ok(plain(contact).includes('PO Box 739, Honiara, Solomon Islands'));
    assert.match(contact, /href="tel:\+6777566868">\+677 756 6868</);
    assert.match(contact, /href="tel:\+6777150132">\+677 715 0132</);
    // The team's email (DECISIONS §45) is left as it is.
    assert.equal(await text('global.footer.email'), 'contact@solomonriseandcare.org');
    assert.ok(!content.BLOCKS.some((b) => b.key === 'global.footer.email'));

    // Our work: each goals block is SRCA's goal alone; the introductions keep their empty
    // default (the team wants page introductions empty).
    // Each area's goals are a list of full sentences, like Job creation's.
    assert.ok((await text('our_work.education.goals.body')).startsWith('Expand school-fee sponsorships to more families.'));
    assert.ok((await text('our_work.basic_needs.goals.body')).startsWith('Build more water and sanitation projects, especially in rural areas.'));
    for (const key of ['our_work.education.hero.intro', 'our_work.basic_needs.hero.intro', 'our_work.jobs.hero.intro']) {
      assert.equal(await text(key), '', `${key} stays empty`);
    }
  });

  test('the board and leadership list gets no one: the founders have their own section on About', async () => {
    const list = await website.getList('about.board.members');
    assert.deepEqual(list.items, []);
    for (const action of ['content.list_item_add', 'content.list_item_publish']) {
      assert.equal(Number((await db('audit_log').where({ action }).count({ n: '*' }).first()).n), 0);
    }
  });

  test('the photos are approved website images the public can use, with SRCA’s description, caption and credit', async () => {
    const expected = {
      tank: { alt: 'A new water tank beside a house.', caption: 'A new water tank', people: 'none', width: 800, height: 600 },
      crew: { alt: 'Four crew members beside a new tank.', caption: 'The crew', people: 'yes', width: 600, height: 800 },
    };
    for (const [name, want] of Object.entries(expected)) {
      const rows = await db('media').where({ sha256: sha256(photo[name].data) });
      assert.equal(rows.length, 1, `${name} is in the library once`);
      const [m] = rows;
      assert.equal(m.kind, 'site_image');
      assert.equal(m.review_status, 'approved');
      assert.equal(m.keep_internal, false);
      assert.equal(m.alt_text, want.alt);
      assert.equal(m.caption, want.caption);
      assert.equal(m.credit, 'Solomon Rise & Care Association');
      assert.equal(m.people_in_photo, want.people);
      assert.equal(m.width, want.width);
      assert.equal(m.height, want.height);
      assert.equal(m.uploaded_by, null);
      assert.equal(m.deleted_at, null);
      assert.ok(await db('v_media_public_usable').where({ media_id: m.id }).first(), `${name} can be shown publicly`);
      const blob = await db('media_blobs').where({ media_id: m.id }).first('thumb');
      assert.ok(blob.thumb?.length, `${name} has its 400 px thumbnail`);
      const upload = await db('audit_log').where({ action: 'media.upload', entity_id: m.id }).first();
      assert.equal(upload.actor_label, LABEL);
      const res = await request.get(`/media/${m.id}?size=full`).expect(200);
      assert.match(res.headers['content-type'], /^image\/jpeg/);
      // The library lists it as a website image a page can use.
      const item = await media.getLibraryItem(m.id);
      assert.equal(item.kind, 'site_image');
    }
    const credited = await db('media').where({ credit: content.PHOTO_CREDIT }).count({ n: '*' }).first();
    assert.equal(Number(credited.n), 2, 'the internal photo and the founders’ portrait were not loaded');
  });

  test('the public pages show the new text', async () => {
    const about = (await request.get('/about').expect(200)).text;
    // The founding year must be in what visitors read, not only in the meta description
    // (which also says "established in 2025"): Our history opens with it.
    const page = parse(about).querySelector('main');
    const year = SEED.mission.match(/established in (\d{4})\./)[1];
    const history = page.querySelector('[data-cms-key="about.history.body"]');
    assert.ok(history, 'Our history is on the page');
    assert.equal(history.hasAttribute('data-cms-placeholder'), false, 'no longer a placeholder');
    assert.ok(history.text.includes(`Corey and Janis Lindley founded SRCA in ${year},`), 'About still gives the founding year, in Our history');
    assert.ok(page.querySelector('[data-cms-key="about.mission.body"]').text.includes('uplifts families in the Solomon Islands'), 'Our mission leads with SRCA’s vision');
    assert.ok(about.includes('Corey Lindley'));
    assert.ok(about.includes('Janis Lindley'));
    assert.ok(about.includes('Together, we rise with dignity'));
    const contact = (await request.get('/contact').expect(200)).text;
    assert.ok(contact.includes('PO Box 739, Honiara, Solomon Islands'));
    assert.ok(contact.includes('href="mailto:contact@solomonriseandcare.org"'), "the team's email is still the link on Contact and in the footer");
    assert.ok(!contact.includes('solomonriseandcare@gmail.com'));
    const accountability = (await request.get('/about/accountability').expect(200)).text;
    assert.ok(accountability.includes('Registered under the Charitable Trust Act (CT 134 of 2026).'), 'legal status is on Accountability');
    assert.ok(accountability.includes('SRCA keeps cash-based accounts and reports to its donors and the authorities every month.'));
    assert.ok(accountability.includes('Information about how SRCA uses its funds will be published here once the figures are approved.'));
    await request.get('/our-work/job-creation').expect(200);
  });

  test('a second --apply changes nothing', async () => {
    const before = await snapshot();
    const r = await run('--apply');
    assert.deepEqual(await snapshot(), before);
    assert.ok(r.blocks.every((b) => b.action === 'same'));
    assert.ok(r.board.every((m) => m.action === 'same'));
    assert.deepEqual(
      r.photos.map((p) => p.action),
      ['same', 'same', 'skip', 'skip'],
    );
    assert.equal(r.needsAttention, false);
  });

  test('held-back text is in no published block; the rest stays as it was', async () => {
    const live = await db('content_blocks as b').join('content_versions as v', 'v.id', 'b.published_version_id').select('b.key', 'v.text_value');
    const markers = [
      ...content.HELD_BACK.filter((h) => h.marker).map((h) => h.marker),
      'primary beneficiaries',
      'P-13',
      'Partnering with local Church leaders',
      'spiritual guidance and direction',
      'beyond our membership',
    ];
    for (const { key, text_value: text } of live) {
      const t = plain(text).toLowerCase();
      for (const marker of markers) assert.ok(!t.includes(marker.toLowerCase()), `${key} contains "${marker}"`);
      if (key !== 'about.team.size') assert.ok(!/\b110\b/.test(t), `${key} mentions 110`);
    }

    const money = await liveOf('accountability.money.body');
    assert.equal(money.row.is_placeholder, true, '"Where the money goes" is still a placeholder');
    assert.equal(money.live.version_no, 1);
    assert.equal(money.live.text_value, cms.sanitizeRich(REGISTRY_BY_KEY.get('accountability.money.body').default));
    const jobs = await liveOf('our_work.jobs.goals.body');
    assert.equal(jobs.row.is_placeholder, true);
    assert.equal((await liveOf('about.team.size')).live.text_value, 'About 110 people work with SRCA.', 'the team chose the deck’s staff count');
    const partners = await db('crm_records').where({ show_as_partner: true }).count({ n: '*' }).first();
    assert.equal(Number(partners.n), partnersBefore, 'no partner was added');
  });

  test('version history shows the change, and Restore brings the placeholder back', async () => {
    const { versions } = await website.blockVersions('about.history.body');
    assert.equal(versions[0].changeNote, content.HISTORY_NOTE);
    assert.equal(versions[0].savedBy, 'The system');
    assert.equal(versions[0].isLive, true);
    const first = versions.at(-1);
    assert.equal(first.savedBy, 'Starting text');

    await website.restoreBlock('about.history.body', first.id, { user: admin });
    await website.publishChanges({ keys: ['about.history.body'] }, { user: admin });
    const { row, live } = await liveOf('about.history.body');
    assert.equal(live.text_value, first.textValue);
    assert.equal(row.is_placeholder, true, 'the restored starting sentence counts as a placeholder again');
  });

  test('running it again leaves text someone published since alone (a Restore included), and says so', async () => {
    await ownerPublishes('about.legal.body', '<p>Wording the owner published.</p>');

    const before = await snapshot();
    const lines = [];
    const r = await main(['--apply', '--text-only'], { log: (l) => lines.push(l) });
    assert.deepEqual(await snapshot(), before, 'nothing was written');
    assert.deepEqual(
      r.blocks.filter((b) => b.action !== 'same').map((b) => [b.key, b.action]),
      [
        ['about.history.body', 'edited'],
        ['about.legal.body', 'edited'],
      ],
    );
    assert.equal(r.needsAttention, true, 'exit status 1: a person decides');
    assert.match(lines.join('\n'), /someone published other text in the editor since; left alone/);
    assert.equal((await liveOf('about.legal.body')).live.text_value, '<p>Wording the owner published.</p>');
    assert.equal((await liveOf('about.history.body')).row.is_placeholder, true, 'the owner’s Restore stands');
  });

  test('--photos-only leaves the text alone, and a photo staff removed from the library is not loaded again', async () => {
    const m = await db('media').where({ sha256: sha256(photo.crew.data) }).first('id');
    await media.deleteLibraryItem(m.id, { user: admin });
    const before = await snapshot();
    const r = await run('--apply', '--photos-only');
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(r.blocks, []);
    assert.deepEqual(r.board, []);
    assert.equal(r.needsAttention, false, 'the edited text is not even looked at');
    assert.deepEqual(
      r.photos.map((p) => [p.file, p.action]),
      [
        ['a-tank.jpg', 'same'],
        ['b-crew.jpg', 'removed'],
        ['c-office.jpg', 'skip'],
        ['42-founders-portrait.jpg', 'skip'],
      ],
    );
    const rows = await db('media').where({ sha256: sha256(photo.crew.data) }).select('deleted_at');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].deleted_at, 'it stays removed');
  });

  test('--overwrite-edits replaces published edits, but never unpublished changes in the editor', async () => {
    const key = 'about.legal.body';
    await website.saveBlock(key, { textValue: '<p>A draft the owner is still writing.</p>' }, { user: admin });

    const r = await main(['--apply', '--text-only', '--overwrite-edits'], { log: quiet });
    assert.deepEqual(
      r.blocks.filter((b) => b.action !== 'same').map((b) => [b.key, b.action]),
      [
        ['about.history.body', 'published'],
        [key, 'conflict'],
      ],
    );
    assert.equal(r.needsAttention, true);
    const history = await liveOf('about.history.body');
    assert.equal(history.live.text_value, stored(blockOf('about.history.body')), 'SRCA’s text is back');
    assert.equal(history.live.change_note, content.HISTORY_NOTE);
    assert.equal(history.live.created_by, null);

    const block = await website.getBlock(key);
    assert.equal(block.live.textValue, '<p>Wording the owner published.</p>');
    assert.equal(block.draft.textValue, '<p>A draft the owner is still writing.</p>');
  });

  test('a block with unpublished changes in the editor is left alone and reported', async () => {
    const key = 'about.legal.body';
    const before = await snapshot();
    const lines = [];
    const r = await main(['--apply', '--content-dir', dir], { log: (l) => lines.push(l) });
    assert.equal(r.blocks.find((b) => b.key === key).action, 'conflict');
    assert.equal(r.needsAttention, true);
    assert.match(lines.join('\n'), /unpublished changes are waiting in the editor/);
    // Everything else was already in place, so this run changed nothing at all.
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(
      r.blocks.filter((b) => b.action !== 'same').map((b) => [b.key, b.action]),
      [[key, 'conflict']],
    );
    await website.discardBlock(key);
  });

  // A race: onPlanned runs between the loader's plan and its writes, standing in for an
  // editor who saves in that gap. The loader must notice and write nothing, so neither
  // the owner's draft is overwritten nor their words published under the script's name.
  test('an editor’s save between the plan and the writes stops the run, and nothing is written', async () => {
    const key = 'about.legal.body';
    const srca = stored(blockOf(key));

    // (a) The plan replaces the owner's published wording; an editor saves meanwhile.
    await ownerPublishes(key, '<p>Owner wording v2.</p>');
    let snap;
    const editorSaves = (text) => async () => {
      await website.saveBlock(key, { textValue: text }, { user: editor });
      snap = await snapshot();
    };
    await assert.rejects(
      main(['--apply', '--text-only', '--overwrite-edits'], { log: quiet, onPlanned: editorSaves('<p>EDITOR DRAFT one.</p>') }),
      /about\.legal\.body changed in the editor while this was running, so nothing was changed/,
    );
    assert.deepEqual(await snapshot(), snap, 'nothing written after the editor’s save');
    let block = await website.getBlock(key);
    assert.equal(block.live.textValue, '<p>Owner wording v2.</p>');
    assert.equal(block.draft.textValue, '<p>EDITOR DRAFT one.</p>', 'the editor’s draft is still theirs');

    // (b) SRCA's text is waiting as a draft, so the plan publishes it; the editor
    // replaces that draft meanwhile, and their text must not go live as the script's.
    await website.saveBlock(key, { textValue: srca }, { user: admin });
    await assert.rejects(
      main(['--apply', '--text-only', '--overwrite-edits'], { log: quiet, onPlanned: editorSaves('<p>EDITOR DRAFT two.</p>') }),
      /changed in the editor while this was running/,
    );
    assert.deepEqual(await snapshot(), snap);
    block = await website.getBlock(key);
    assert.equal(block.live.textValue, '<p>Owner wording v2.</p>', 'the editor’s draft was not published');
    assert.equal(block.draft.textValue, '<p>EDITOR DRAFT two.</p>');
    const published = await db('audit_log').where({ action: 'content.publish', actor_label: LABEL, entity_id: String((await liveOf(key)).row.id) });
    assert.ok(published.length > 0);
    assert.ok(published.every((a) => !String(a.after.textValue).includes('EDITOR DRAFT')), 'nothing of the editor’s was published as the script’s');
    await website.discardBlock(key);
  });

  test('the team’s corrections to a photo’s words (PHOTO_TEXT) replace photos.json’s, but never words staff changed', async () => {
    const fix = content.PHOTO_TEXT['28-wash-station.jpg'];
    const original = { people_in_photo: 'yes', alt_text: 'A completed WASH station beside a home.', caption: 'A completed WASH station' };
    const wash = { file: '28-wash-station.jpg', data: makeJpeg({ width: 640, height: 480, seed: 728 }), thumb: makeJpeg({ width: 320, height: 240, seed: 728 }), entry: original };
    const d = contentFolder('srca-client-wash-', [wash]);
    try {
      const go = () => main(['--photos-only', '--apply', '--content-dir', d], { log: quiet });
      const row = () => db('media').where({ sha256: sha256(wash.data) }).whereNull('deleted_at').first('id', 'alt_text', 'caption');
      // A new photo is loaded with the corrected words.
      await go();
      assert.deepEqual(await row().then((r) => [r.alt_text, r.caption]), [fix.alt_text, fix.caption]);
      // Loaded earlier with photos.json's own words: corrected on the next run.
      await db('media').where({ id: (await row()).id }).update({ alt_text: original.alt_text, caption: original.caption });
      const out = await go();
      assert.equal(out.photos.find((p) => p.file === wash.file).action, 'reworded');
      assert.deepEqual(await row().then((r) => [r.alt_text, r.caption]), [fix.alt_text, fix.caption]);
      // Words staff wrote in Photos & files are kept.
      await db('media').where({ id: (await row()).id }).update({ alt_text: 'Staff wrote this.' });
      const kept = await go();
      assert.equal(kept.photos.find((p) => p.file === wash.file).action, 'same');
      assert.equal((await row()).alt_text, 'Staff wrote this.');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('a photos.json field the library refuses stops --apply before anything is written', async () => {
    const good = { file: 'e-good.jpg', data: makeJpeg({ width: 320, height: 240, seed: 801 }), thumb: makeJpeg({ width: 320, height: 240, seed: 801 }), entry: { people_in_photo: 'none', alt_text: 'A tank.', caption: 'Fine' } };
    const long = { file: 'f-long.jpg', data: makeJpeg({ width: 320, height: 240, seed: 802 }), thumb: makeJpeg({ width: 320, height: 240, seed: 802 }), entry: { people_in_photo: 'none', alt_text: 'Another tank.', caption: 'x'.repeat(600) } };
    const d = contentFolder('srca-client-fields-', [good, long]);
    try {
      await ownerPublishes('about.legal.body', '<p>Owner wording v3.</p>');
      const before = await snapshot();
      const dry = await main(['--content-dir', d, '--overwrite-edits'], { log: quiet });
      assert.deepEqual(
        dry.photos.map((p) => [p.file, p.action]),
        [
          ['e-good.jpg', 'add'],
          ['f-long.jpg', 'error'],
        ],
      );
      assert.match(dry.photos[1].reason, /caption/);
      assert.equal(dry.needsAttention, true);
      const r = await main(['--apply', '--content-dir', d, '--overwrite-edits'], { log: quiet });
      assert.equal(r.needsAttention, true);
      assert.deepEqual(await snapshot(), before, 'no text and no photo was written');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  // Exit status 1 means "a person must decide" (text someone edited). DB_POOL_MAX=1
  // proves the loader's whole transaction runs on one connection; a second connection
  // would wait forever and the run would time out.
  test('from the command line: exit status 1 for edited text, and it works with a one-connection pool', async () => {
    const exec = (args, env = {}) =>
      promisify(execFile)(process.execPath, ['scripts/load-client-content.mjs', ...args], {
        cwd: new URL('../..', import.meta.url),
        env: { ...process.env, DB_NAME: dbName, NODE_ENV: 'test', ...env },
        timeout: 30_000,
      });
    // about.legal.body carries the owner's wording from the test above.
    await assert.rejects(exec(['--apply', '--text-only']), (err) => err.code === 1 && /edited\s+about\.legal\.body/.test(err.stdout));

    // The whole text transaction, publishChanges' own reads included, runs on the one
    // connection the transaction holds (a second one would time out and exit 1).
    const { stdout } = await exec(['--apply', '--text-only', '--overwrite-edits'], { DB_POOL_MAX: '1' });
    assert.match(stdout, /Done: 1 change\(s\) published/);
    assert.equal((await liveOf('about.legal.body')).live.text_value, stored(blockOf('about.legal.body')));
  });
});
