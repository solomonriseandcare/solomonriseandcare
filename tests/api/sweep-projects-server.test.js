// Overnight sweep, area "projects-server": regressions for the confirmed findings.
//   1. A published story of a project hidden from the website says so (the Stories
//      list and the publish messages), since the public does not see it yet.
//   2. Add project (a draft added) reports every check-in it wrote, not only the past ones.
//   3. Website → Projects on the website saves a project's switches in one transaction:
//      a refused map pin leaves Show on website as it was.
//   4. Removing an unused tag deletes it under the same lock that found it unused, so a
//      project Save that ticks it at that moment is refused instead of losing the link.
//   5. Two people adding the same new tag (or two projects with the same name) at the
//      same instant: the second gets a message or the tag reused, never a 500.
// The races (3 to 5) are forced with row and table locks, not timing: the test waits in
// pg_locks until the other transaction is blocked before it lets the first one go.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { HttpError } = await import('../../src/middleware/errors.js');
const { createProject, saveProjectPage, parseProjectPageForm, slugify } = await import('../../src/services/projects.js');
const stories = await import('../../src/services/stories.js');
const { staffToday } = await import('../../src/services/checkins.js');
const { saveProjectWebsite } = await import('../../src/services/project-website.js');
const { createPin } = await import('../../src/services/pins.js');
const tags = await import('../../src/services/projectTags.js');

const people = {};
let admin;
let today;
let refs;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const toastOf = async (who, url) => /class="toast__text">([^<]*)</.exec((await page(who, url).expect(200)).text)?.[1] ?? '';
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const checkinCount = (projectId) =>
  db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', projectId).count({ n: '*' }).first().then((r) => Number(r.n));

let seq = 0;
const unique = (label) => {
  seq += 1;
  return `${label} ${process.pid}-${seq}`;
};

/** A project made by the service (published unless told otherwise). */
async function newProject(overrides = {}) {
  const { project } = await createProject(
    { name: unique('Sweep project'), projectTypeId: refs.school.id, provinceId: refs.province.id, areaLabel: 'Lata area, Temotu', status: 'active', startDate: '2026-01-05', isPublished: true, ...overrides },
    { user: admin },
  );
  return project;
}

/** A project row with a public map point, inserted directly (as tests/api/pins.test.js does). */
async function locatedProject({ isPublished = false } = {}) {
  const focus = await db('focus_areas').where({ key: 'water' }).first('id');
  const [p] = await db('projects')
    .insert({
      slug: `sweep-${randomBytes(4).toString('hex')}`,
      name: unique('Located project'),
      project_type_id: refs.school.id,
      focus_area_id: focus.id,
      province_id: refs.province.id,
      area_label: 'Auki area, Malaita',
      public_lat: -8.77,
      public_lon: 160.7,
      status: 'active',
      start_date: '2026-01-05',
      is_published: isPublished,
    })
    .returning('*');
  return p;
}

async function consent() {
  const id = randomUUID();
  await db('consent_records').insert({
    id,
    consenter_name: `Person ${randomUUID().slice(0, 6)}`,
    relationship: 'self',
    subject_kind: 'adult',
    subject_name: null,
    allows_photo: false,
    allows_story: true,
    allows_name: false,
    method: 'signed_paper',
    obtained_by: people.field.id,
    obtained_at: new Date(),
  });
  return id;
}

/**
 * Wait until `n` lock requests of this test's database are waiting (not granted), read
 * through `conn` (a transaction that is itself holding a lock, so it needs no other
 * connection from the small test pool).
 */
async function waitForBlocked(conn, n) {
  for (let i = 0; i < 1000; i += 1) {
    await conn.raw('select pg_stat_clear_snapshot()');
    const { rows } = await conn.raw(
      `select count(*)::int as n from pg_locks l
        where not l.granted and l.pid in (select pid from pg_stat_activity where datname = current_database())`,
    );
    if (rows[0].n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${n} blocked lock requests`);
}

/** A transaction left open: `run(trx)` inside it, then `release()` commits it. */
async function openTransaction() {
  const trx = await db.transaction();
  return { trx, release: () => trx.commit() };
}

before(async () => {
  people.admin = await session(['admin']);
  people.field = await session(['field']);
  admin = { id: people.admin.id, roles: ['admin'] };
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Temotu' }).first(),
  };
});

describe('finding 1: a published story of a hidden project says it is not public yet', () => {
  test('the Stories list marks it and the switch’s message says when it will show', async () => {
    const project = await newProject({ isPublished: false });
    const consentId = await consent();
    const created = await form(people.admin, `/admin/projects/${project.id}/stories`, { consentRecordId: consentId, title: 'A story', body: 'What happened, in their words.' });
    assert.equal(created.status, 303, created.text?.slice(0, 200));
    const storyId = /\/stories\/([0-9a-f-]{36})$/.exec(created.headers.location)[1];

    await form(people.admin, `/admin/projects/stories/${storyId}/website`, { on: '1', back: '/admin/projects/stories' }).expect(303);
    const listPage = await page(people.admin, '/admin/projects/stories').expect(200);
    assert.match(listPage.text, /class="toast__text">Published\. It will show on the website once the project is shown there\.</);
    assert.match(listPage.text, /Project hidden from the website/);

    const [row] = (await stories.listAllStories({ projectId: project.id }, { user: admin })).filter((r) => r.id === storyId);
    assert.equal(row.onWebsite, true, 'the switch still shows On (and posts on=0)');
    assert.equal(row.projectHidden, true);
    assert.deepEqual(await stories.listPublicStories({ projectId: project.id }), [], 'the public does not see it');

    // Shown on the website: the story is public and the row no longer says hidden.
    await db('projects').where({ id: project.id }).update({ is_published: true });
    const [shown] = (await stories.listAllStories({ projectId: project.id }, { user: admin })).filter((r) => r.id === storyId);
    assert.equal(shown.projectHidden, false);
    assert.equal((await stories.listPublicStories({ projectId: project.id })).length, 1);
    assert.doesNotMatch((await page(people.admin, '/admin/projects/stories').expect(200)).text, /Project hidden from the website/);
  });

  test('Save and Publish on the story’s page words its message from the project', async () => {
    const project = await newProject({ isPublished: false });
    const consentId = await consent();
    const created = await form(people.admin, `/admin/projects/${project.id}/stories`, { consentRecordId: consentId, title: 'A story', body: 'Their words.' });
    const storyId = /\/stories\/([0-9a-f-]{36})$/.exec(created.headers.location)[1];
    await form(people.admin, `/admin/projects/${project.id}/stories/${storyId}`, { title: 'A story', body: 'Their words.', action: 'publish' }).expect(303);
    assert.equal(await toastOf(people.admin, `/admin/projects/${project.id}/stories/${storyId}`), 'Published. It will show on the website once the project is shown there.');

    const out = await stories.setStoryOnWebsite(storyId, true, { user: admin });
    assert.deepEqual(out, { onWebsite: true, changed: false, projectShown: false });
  });
});

describe('finding 2: Add project reports every check-in it wrote', () => {
  test('a draft added with an edited check-in row counts the upcoming and the past days', async () => {
    const startDate = daysFrom(today, -70);
    const base = { name: unique('Draft to add'), projectTypeId: String(refs.school.id), provinceId: String(refs.province.id), areaLabel: 'Auki area, Malaita', status: 'active', startDate, progressMode: 'ongoing' };
    const draft = await saveProjectPage(null, parseProjectPageForm({ ...base, saveAs: 'draft' }), { user: admin });
    assert.equal(draft.isDraft, true);
    const id = draft.project.id;
    assert.equal(await checkinCount(id), 0, 'a draft has no check-ins');
    const rule = await db('project_checkin_rules').where({ project_id: id }).first();
    const row = await db('projects').where({ id }).first();

    const out = await saveProjectPage(
      id,
      parseProjectPageForm({
        ...base,
        saveAs: 'add',
        checkinsSent: '1',
        'ckId-1': String(rule.id),
        'ckName-1': 'Monthly news',
        'ckType-1': 'entry',
        'ckEvery-1': 'month',
        'ckStart-1': startDate,
        'ckPhotos-1': '0',
      }),
      { user: admin, expectedUpdatedAt: row.updated_at.toISOString() },
    );
    assert.equal(out.added, true);
    const written = await checkinCount(id);
    assert.ok(written > 0);
    assert.equal(out.checkinsAdded, written, `the flash counts all ${written} check-ins written`);
  });
});

describe('finding 3: Projects on the website saves a project in one transaction', () => {
  test('a pin the map refuses leaves Show on website as it was', async () => {
    const project = await locatedProject({ isPublished: false });
    // A draft pin holding a photo without its consent tick (allowed for a draft; only
    // publishing checks it), so turning On the map is refused by the pin's own rules.
    const [m] = await db('media')
      .insert({ kind: 'site_image', mime_type: 'image/jpeg', width: 1200, height: 800, byte_size: 1234, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'A test picture' })
      .returning('id');
    await createPin({ projectId: project.id, cardText: 'A short sentence.', photoMediaId: m.id, photoConsentConfirmed: false }, { user: admin });

    await assert.rejects(
      saveProjectWebsite(project.id, { showOnWebsite: true, onMap: true, cardText: 'A short sentence.' }, { user: admin }),
      (err) => err instanceof HttpError && err.status === 422 && err.code === 'photo_consent_required',
    );
    const after = await db('projects').where({ id: project.id }).first('is_published');
    assert.equal(after.is_published, false, 'Show on website was not saved without its pin');
    const audits = await db('audit_log').where({ action: 'project.update', entity_type: 'project', entity_id: String(project.id) }).count({ n: '*' }).first();
    assert.equal(Number(audits.n), 0, 'and no audit row says it was');
  });
});

describe('finding 4: removing an unused tag while a project Save ticks it', () => {
  test('the Save is refused with the field message; no link is lost silently', async () => {
    const tag = await tags.createTag({ name: unique('Race tag') }, { user: admin });
    const project = await locatedProject();

    // C holds project_tag_links so removeTag stops on its link count (with the tag's row
    // lock already taken), then a project Save ticks the tag.
    const c = await openTransaction();
    await c.trx.raw('lock table project_tag_links in access exclusive mode');
    const removing = tags.removeTag(tag.id, { user: admin });
    await waitForBlocked(c.trx, 1);
    let saveError = null;
    const saving = db
      .transaction((trx) => tags.setProjectTags(trx, project.id, [tag.id]))
      .then(
        () => 'saved',
        (err) => {
          saveError = err;
          return 'refused';
        },
      );
    await waitForBlocked(c.trx, 2);
    await c.release();

    const [removed, saved] = await Promise.all([removing, saving]);
    assert.equal(removed.deleted, true, 'the tag nobody used was deleted');
    const link = await db('project_tag_links').where({ project_id: project.id, tag_id: tag.id }).first();
    if (saved === 'saved') assert.ok(link, 'a Save that succeeded keeps its link');
    assert.equal(saved, 'refused', 'the Save that raced the delete is refused');
    assert.ok(saveError instanceof HttpError && saveError.status === 422, `a field message, not a database error (got ${saveError?.code})`);
    assert.equal(saveError.details?.field, 'tagIds');
    assert.equal(await db('project_tags').where({ id: tag.id }).first(), undefined);
  });

  test('a tag a project still carries is retired, not deleted', async () => {
    const tag = await tags.createTag({ name: unique('Kept tag') }, { user: admin });
    const project = await locatedProject();
    await db.transaction((trx) => tags.setProjectTags(trx, project.id, [tag.id]));
    const out = await tags.removeTag(tag.id, { user: admin });
    assert.deepEqual([out.retired, out.deleted, out.projects], [true, false, 1]);
    assert.ok(await db('project_tag_links').where({ project_id: project.id, tag_id: tag.id }).first());
  });
});

describe('finding 5: the same new name added twice at the same instant', () => {
  /** Run `second()` while transaction A has made `firstFn(A)` but not committed, then commit A. */
  async function raced(firstFn, second) {
    const a = await openTransaction();
    const first = await firstFn(a.trx);
    let err = null;
    const out = second().then(
      (v) => v,
      (e) => {
        err = e;
        return null;
      },
    );
    await waitForBlocked(a.trx, 1);
    await a.release();
    return { first, value: await out, err };
  }

  test('Tags page: the second Add gets the name-taken message, not a 500', async () => {
    const name = unique('Water');
    const { err } = await raced(
      (trx) => tags.createTag({ name }, { trx, user: admin }),
      () => tags.createTag({ name }, { user: admin }),
    );
    assert.ok(err instanceof HttpError, `an HttpError, not ${err?.constructor?.name} ${err?.code}`);
    assert.ok([409, 422].includes(err.status));
    assert.equal(err.details?.field, 'name');
    assert.match(err.message, new RegExp(`“${name}”`));
  });

  test('project page: “+ New tag” typed by two people at once reuses the tag', async () => {
    const name = unique('Water');
    const { first, value, err } = await raced(
      (trx) => tags.createTag({ name }, { trx, user: admin, reuse: true }),
      () => db.transaction((trx) => tags.createTag({ name }, { trx, user: admin, reuse: true })),
    );
    assert.equal(err, null, `no error (got ${err?.code}: ${err?.message})`);
    assert.equal(value.id, first.id, 'the second Save ticks the tag the first one added');
    assert.equal(value.reused, true);
  });

  test('two new projects with the same name: the second Save gets a field message', async () => {
    const name = unique('Same name');
    const body = { name, projectTypeId: String(refs.school.id), provinceId: String(refs.province.id), areaLabel: 'Auki area, Malaita', status: 'active', startDate: daysFrom(today, -5), progressMode: 'ongoing' };
    const focus = await db('focus_areas').where({ key: 'water' }).first('id');
    const { err } = await raced(
      (trx) =>
        trx('projects').insert({
          slug: slugify(name),
          name,
          project_type_id: refs.school.id,
          focus_area_id: focus.id,
          province_id: refs.province.id,
          area_label: 'Auki area, Malaita',
          status: 'active',
          start_date: '2026-01-05',
        }),
      () => saveProjectPage(null, parseProjectPageForm(body), { user: admin }),
    );
    assert.ok(err instanceof HttpError, `an HttpError, not ${err?.constructor?.name} ${err?.code}`);
    assert.equal(err.status, 409);
    assert.equal(err.details?.field, 'name');
    // Saving again works: the slug is free of the new project's now.
    const again = await saveProjectPage(null, parseProjectPageForm(body), { user: admin });
    assert.notEqual(again.project.slug, slugify(name));
  });
});
