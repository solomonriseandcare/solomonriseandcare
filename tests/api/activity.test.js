// Activity history (§9.12, DECISIONS §49): the audit log, read-only, filtered by
// person, action, item and date, for admins only. It must show only what the log
// holds and say what the log leaves out.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { audit } = await import('../../src/services/audit.js');
const { COVERAGE, actionLabel, parseActivityFilters } = await import('../../src/services/activity.js');

const people = {};
// The results table only: the filter form's dropdowns name every action too.
const results = (html) => /<tbody>[\s\S]*<\/tbody>/.exec(html)?.[0] ?? '';
const mainOf = (html) => /<main[\s\S]*<\/main>/.exec(html)?.[0] ?? '';
async function session(roles, displayName) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, get: (url) => request.get(url).set('Cookie', cookie) };
}

let projectId;
before(async () => {
  people.admin = await session(['admin'], 'Ana Admin');
  people.editor = await session(['editor'], 'Eli Editor');
  people.viewer = await session(['viewer']);
  const type = await db('project_types').first('id', 'default_focus_area_id');
  [{ id: projectId }] = await db('projects')
    .insert({
      slug: 'activity-test-project',
      name: 'Activity test project',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: '2026-01-01',
      status: 'active',
      is_example: true,
    })
    .returning('id');
  const as = (user) => ({ user: { id: user.id }, ip: null, id: null });
  await audit(as(people.editor), { action: 'project.update', entityType: 'project', entityId: projectId, before: { name: 'Old name' }, after: { name: 'Activity test project' } });
  await audit(as(people.admin), { action: 'settings.update', entityType: 'setting', entityId: 'business_days', reason: 'Office now works Saturdays' });
  await audit(null, { action: 'checkin.generate', actorLabel: 'system' });
  // An old entry, outside a narrow date range.
  await db('audit_log').insert({ actor_user_id: people.editor.id, action: 'crm.status_change', entity_type: 'crm_record', entity_id: '999999', at: new Date('2025-03-10T15:00:00Z'), created_at: new Date('2025-03-10T15:00:00Z') });
});

describe('who may open Activity history', () => {
  test('admins only (audit.view); editors and viewers are refused', async () => {
    await people.admin.get('/admin/activity').expect(200);
    await people.editor.get('/admin/activity').expect(403);
    await people.viewer.get('/admin/activity').expect(403);
  });

  test('it is read-only: there is nothing to post to', async () => {
    for (const path of ['/admin/activity', '/admin/activity/1']) {
      const res = await request.post(path).set('Cookie', people.admin.cookie).set('X-CSRF-Token', people.admin.csrf).type('form').send({});
      assert.equal(res.status, 404, path);
    }
    const page = (await people.admin.get('/admin/activity').expect(200)).text;
    assert.doesNotMatch(mainOf(page), /<form[^>]*method="post"/i, 'only the GET filter form');
  });
});

describe('what it shows', () => {
  test('entries newest first, with who, what, the item and its link, and the snapshot', async () => {
    const page = results((await people.admin.get('/admin/activity').expect(200)).text);
    const project = page.indexOf('Projects: update');
    const old = page.indexOf('CRM: status change');
    assert.ok(project > 0 && old > project, 'newest first');
    assert.match(page, /Eli Editor/);
    assert.match(page, new RegExp(`href="/admin/projects/${projectId}">Open`));
    assert.match(page, /&#34;Old name&#34;/, 'the before snapshot is shown, escaped');
    assert.match(page, /Reason: Office now works Saturdays/);
    assert.match(page, /system<br><span class="field__help">not a staff account/);
  });

  test('says what is and isn’t recorded, from the same list the service keeps', async () => {
    const page = (await people.admin.get('/admin/activity').expect(200)).text;
    assert.match(page, /What is and isn’t recorded here/);
    for (const r of COVERAGE.notRecorded) assert.ok(page.includes(r.what.replace(/’/g, '’')), r.what);
  });
});

describe('filters', () => {
  const rows = (html) => [...html.matchAll(/data-activity-entry="(\d+)"/g)].length;

  test('by person', async () => {
    const page = results((await people.admin.get(`/admin/activity?who=u${people.editor.id}`).expect(200)).text);
    assert.match(page, /Projects: update/);
    assert.doesNotMatch(page, /Settings: update/);
    const system = results((await people.admin.get('/admin/activity?who=l%3Asystem').expect(200)).text);
    assert.match(system, /Check-ins: generate/);
    assert.doesNotMatch(system, /Projects: update/);
  });

  test('by action, exactly or a whole family', async () => {
    const exact = results((await people.admin.get('/admin/activity?action=settings.update').expect(200)).text);
    assert.match(exact, /Settings: update/);
    assert.doesNotMatch(exact, /Projects: update/);
    const family = results((await people.admin.get('/admin/activity?action=crm.*').expect(200)).text);
    assert.match(family, /CRM: status change/);
    assert.doesNotMatch(family, /Settings: update/);
  });

  test('by item, and dates in the staff time zone', async () => {
    const item = results((await people.admin.get(`/admin/activity?itemType=project&itemId=${projectId}`).expect(200)).text);
    assert.equal(rows(item), Number((await db('audit_log').where({ entity_type: 'project', entity_id: String(projectId) }).count({ n: '*' }).first()).n));
    const dated = results((await people.admin.get('/admin/activity?from=2025-03-01&to=2025-03-31').expect(200)).text);
    assert.match(dated, /CRM: status change/);
    assert.doesNotMatch(dated, /Projects: update/);
    // Reversed dates are swapped, not refused; nonsense is dropped.
    const reversed = results((await people.admin.get('/admin/activity?from=2025-03-31&to=2025-03-01').expect(200)).text);
    assert.match(reversed, /CRM: status change/);
    await people.admin.get('/admin/activity?who=%3Cscript%3E&action=DROP&from=yesterday&page=-3').expect(200);
  });

  test('the filter parser keeps only well-formed values', () => {
    assert.deepEqual(parseActivityFilters({ who: 'u12', action: 'crm.*', itemType: 'project', from: '2026-01-01', page: '2' }), {
      who: 'u12',
      action: 'crm.*',
      itemType: 'project',
      from: '2026-01-01',
      page: 2,
    });
    assert.deepEqual(parseActivityFilters({ who: 'x', action: 'crm', itemType: 'Bad Type', from: 'soon' }), { page: 1 });
    assert.equal(actionLabel('crm.status_change'), 'CRM: status change');
    assert.equal(actionLabel('brandnew.thing_done'), 'brandnew: thing done');
  });
});
