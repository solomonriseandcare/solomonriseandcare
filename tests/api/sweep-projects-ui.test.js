// Overnight sweep, area projects-ui: regressions for the bugs found in the Projects,
// To review and Stories screens.
//   1. The To review card's consent picker says which project it belongs to
//      (data-project-id), so review.js adds a consent recorded on one card only to
//      pickers of that project (the browser half is in
//      tests/e2e/sweep-projects-ui.desktop.spec.js).
//   2. Stories → New from a field entry: the no-JavaScript "Record a new consent" link
//      carries back= as a real query parameter (it was escaped twice, so it arrived as
//      "amp;back" and the person landed on To review instead of their story).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { createProject } = await import('../../src/services/projects.js');

const people = {};
let project;
let otherProject;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);

/** The decoded value of an attribute (the HTML escapes EJS writes, undone). */
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

let seq = 0;
async function newProject() {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const province = await db('provinces').where({ name: 'Temotu' }).first();
  const { project: p } = await createProject(
    { name: `Sweep projects-ui ${process.pid}-${seq}`, projectTypeId: type.id, provinceId: province.id, areaLabel: 'Lata area, Temotu', status: 'active', startDate: '2026-01-05', isPublished: true },
    { user: { id: people.admin.id, roles: ['admin'] } },
  );
  return p;
}

async function entry(projectId, { entryType = 'visit', status = 'pending_review', note = 'An example entry.' } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: entryType,
    submitted_by: people.field.id,
    device_created_at: new Date(),
    visit_date: '2026-11-02',
    note,
    gps_status: 'unavailable',
    status,
    reviewed_by: status === 'approved' ? people.admin.id : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    client_app_version: 'test',
  });
  return id;
}

async function photo(reportId) {
  const data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64), Buffer.from([0xff, 0xd9])]);
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 800,
      height: 600,
      byte_size: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      people_in_photo: 'unknown',
      keep_internal: false,
      review_status: 'pending',
      report_id: reportId,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb: data });
  return m.id;
}

before(async () => {
  people.admin = await session(['admin']);
  people.field = await session(['field']);
  project = await newProject();
  otherProject = await newProject();
});

describe('To review: each consent picker names its project', () => {
  test('with All projects, every photo picker carries its own card’s project id', async () => {
    const a = await entry(project.id);
    const b = await entry(otherProject.id);
    const pa = await photo(a);
    const pb = await photo(b);
    const res = await page(people.admin, '/admin/projects/review').expect(200);
    const select = (mediaId) => new RegExp(`<select[^>]*name="consent-${mediaId}"[^>]*>`).exec(res.text)?.[0] ?? '';
    assert.match(select(pa), new RegExp(`data-project-id="${project.id}"`), 'project A’s picker');
    assert.match(select(pb), new RegExp(`data-project-id="${otherProject.id}"`), 'project B’s picker');
  });
});

describe('Stories → New: the no-JavaScript consent link', () => {
  test('from a field entry, back= returns to this story form', async () => {
    const reportId = await entry(project.id, { entryType: 'story', status: 'approved', note: 'The day the well was finished.' });
    const res = await page(people.admin, `/admin/projects/${project.id}/stories/new?entry=${reportId}`).expect(200);
    const href = /<a class="rev-consent__new"[^>]*href="([^"]*)"/.exec(res.text)?.[1];
    assert.ok(href, 'the link is drawn');
    assert.doesNotMatch(href, /&amp;amp;/, 'escaped once, not twice');
    const url = new URL(decode(href), 'http://localhost');
    assert.deepEqual([...url.searchParams.keys()], ['report', 'back']);
    assert.equal(url.searchParams.get('report'), reportId);
    assert.equal(url.searchParams.get('back'), `/admin/projects/${project.id}/stories/new?entry=${reportId}`);

    // The consent form then carries that back address in its hidden field.
    const consentForm = await page(people.admin, `${url.pathname}${url.search}`).expect(200);
    const back = /name="back" value="([^"]*)"/.exec(consentForm.text)?.[1];
    assert.equal(decode(back ?? ''), `/admin/projects/${project.id}/stories/new?entry=${reportId}`);
  });

  test('without an entry, the link carries only back=', async () => {
    const res = await page(people.admin, `/admin/projects/${project.id}/stories/new`).expect(200);
    const href = /<a class="rev-consent__new"[^>]*href="([^"]*)"/.exec(res.text)?.[1];
    const url = new URL(decode(href), 'http://localhost');
    assert.deepEqual([...url.searchParams.keys()], ['back']);
    assert.equal(url.searchParams.get('back'), `/admin/projects/${project.id}/stories/new`);
  });
});
