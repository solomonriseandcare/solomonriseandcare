// Role limits (§4, §21.1 #4) as far as phase 1 has routes: who may open the admin, an
// admin-only API, and the capability map every later route uses through requireCan.
// Data-level rules (own entries, assigned projects) are tested with their features.
//
// How roles work: a person holds one or more roles (admin, editor = "Website editor",
// viewer = "View only", field = "Field staff"). Routes never test role names; they ask
// for a capability (requireCan('crm.export')), and src/middleware/roles.js maps each
// capability to the roles that hold it. Holding several roles gives the union.
// Set-up: one app and database; one account per role, each signed in through the real
// /login and /mfa (createUser + signIn). The last group builds a tiny Express app with
// a fake user header so requireCan and requireRole can be checked on their own.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { agent } = await createTestApp();
const { can, capabilitiesOf, CAPABILITIES, ROLES, ROLE_LABELS, ROLE_ORDER, INVITE_ROLES, roleLabels } = await import('../../src/middleware/roles.js');
const { requireCan, requireRole } = await import('../../src/middleware/auth.js');

const people = {};
for (const role of ['admin', 'editor', 'viewer', 'field']) {
  const user = await createUser({ roles: [role] });
  const a = agent();
  await signIn(a, user);
  people[role] = { user, agent: a };
}

describe('who can open the admin (§21.1 #4)', () => {
  test('a field account cannot open /admin', async () => {
    const res = await people.field.agent.get('/admin').expect(403);
    assert.match(res.text, /data-cms-key="errors\.forbidden\.title"/);
    await people.field.agent.get('/admin/team').expect(403);
  });

  test('a field account cannot call the admin APIs', async () => {
    const res = await people.field.agent.get('/api/admin/anything').expect(403);
    assert.equal(res.body.error.code, 'forbidden');
  });

  test('admin, editor and viewer get past the /admin gate', async () => {
    for (const role of ['admin', 'editor', 'viewer']) {
      const res = await people[role].agent.get('/admin');
      assert.notEqual(res.status, 403, role);
      assert.notEqual(res.status, 401, role);
    }
  });

  test('visitors are sent to sign-in', async () => {
    await agent().get('/admin').expect(303).expect('Location', '/login?next=%2Fadmin');
  });
});

describe('admin-only routes', () => {
  test('a viewer cannot reach /api/health/deep; an admin can', async () => {
    const viewer = await people.viewer.agent.get('/api/health/deep').expect(403);
    assert.equal(viewer.body.error.code, 'forbidden');
    await people.editor.agent.get('/api/health/deep').expect(403);
    await people.field.agent.get('/api/health/deep').expect(403);
    const admin = await people.admin.agent.get('/api/health/deep').expect(200);
    assert.equal(admin.body.db.ok, true);
  });
});

describe('capability map (§4 table)', () => {
  const u = (role) => ({ roles: [role] });

  test('a viewer cannot edit or export', () => {
    for (const cap of ['website.edit', 'website.publish', 'projects.edit', 'entries.review', 'crm.edit', 'crm.export', 'consent.manage']) {
      assert.equal(can(u('viewer'), cap), false, cap);
    }
    assert.equal(can(u('viewer'), 'crm.view'), true);
  });

  test('a Website editor holds the Website and the admin shell, nothing else (final polish D4, R23)', () => {
    assert.deepEqual(capabilitiesOf(u('editor')).sort(), ['admin.home', 'website.edit', 'website.publish', 'website.view']);
    for (const cap of ['crm.view', 'crm.edit', 'crm.export', 'audit.view', 'team.manage', 'entries.view', 'entries.review', 'projects.view', 'projects.edit', 'board.view', 'board.score', 'consent.manage', 'insights.view', 'metrics.view', 'activity.website', 'dashboard.view']) {
      assert.equal(can(u('editor'), cap), false, cap);
    }
  });

  test('a field account can only use the field app', () => {
    assert.deepEqual(capabilitiesOf(u('field')), ['field.use']);
  });

  test('an admin holds every capability', () => {
    assert.deepEqual(capabilitiesOf(u('admin')).sort(), Object.keys(CAPABILITIES).sort());
  });

  test('roles combine: editor + field can use both surfaces', () => {
    const both = { roles: ['editor', 'field'] };
    assert.equal(can(both, 'field.use'), true);
    assert.equal(can(both, 'website.publish'), true);
    assert.equal(can(both, 'crm.export'), false);
    assert.equal(can(both, 'entries.view'), false, 'field staff review nothing in the admin');
  });

  test('the redesign screens (2026-12): who may see insights, spending and website activity', () => {
    const holders = (cap) => ['admin', 'editor', 'viewer', 'field'].filter((r) => can(u(r), cap));
    assert.deepEqual(holders('insights.view'), ['admin', 'viewer']);
    assert.deepEqual(holders('spending.view'), ['admin', 'viewer']);
    assert.deepEqual(holders('spending.refresh'), ['admin']);
    assert.deepEqual(holders('activity.website'), ['admin'], 'Activity Undo closes for Website editors (D4)');
  });

  test('the final-polish capabilities (D4): Dashboard, deleting projects, the news report', () => {
    const holders = (cap) => ['admin', 'editor', 'viewer', 'field'].filter((r) => can(u(r), cap));
    assert.deepEqual(holders('dashboard.view'), ['admin', 'viewer']);
    assert.deepEqual(holders('projects.delete'), ['admin']);
    assert.deepEqual(holders('news.manage'), ['admin']);
  });

  // A snapshot of the whole capability map, so any change to who may do what fails
  // here and has to be made on purpose, with this table updated.
  test('the map as of final polish: only the Website editor changed, View only kept its grants (D4)', () => {
    // The §4 table as it stood on 2026-12-01 (DECISIONS: "Roles: no permission changes"),
    // with the editor narrowed to the Website (final polish D4, R23; Clint and Jaemin:
    // "Website editor should only be able to see the website tab and edit the website").
    // Every other role's grants are unchanged.
    const before = {
      'field.use': ['admin', 'field'],
      'admin.home': ['admin', 'editor', 'viewer'],
      'website.view': ['admin', 'editor', 'viewer'],
      'website.edit': ['admin', 'editor'],
      'website.publish': ['admin', 'editor'],
      'website.approve': ['admin'],
      'projects.view': ['admin', 'editor', 'viewer'],
      'projects.edit': ['admin', 'editor'],
      'metrics.view': ['admin', 'editor', 'viewer'],
      'metrics.edit': ['admin'],
      'metrics.approve': ['admin'],
      'entries.view': ['admin', 'editor', 'viewer'],
      'entries.review': ['admin', 'editor'],
      'consent.manage': ['admin', 'editor'],
      'crm.view': ['admin', 'editor', 'viewer'],
      'crm.edit': ['admin', 'editor'],
      'crm.export': ['admin'],
      'board.view': ['admin', 'editor'],
      'board.manage': ['admin'],
      'board.score': ['admin', 'editor'],
      'team.manage': ['admin'],
      'data.manage': ['admin'],
      'audit.view': ['admin'],
      'settings.manage': ['admin'],
    };
    const narrowed = ['admin.home', 'website.view', 'website.edit', 'website.publish'];
    for (const [cap, roles] of Object.entries(before)) {
      const expected = narrowed.includes(cap) ? roles : roles.filter((r) => r !== 'editor');
      assert.deepEqual([...CAPABILITIES[cap]], expected, cap);
    }
  });

  test('role words: Field staff, Admin, View only, Website editor; Invite offers Website editor, not View only (R23)', () => {
    assert.deepEqual(ROLE_LABELS, { admin: 'Admin', editor: 'Website editor', viewer: 'View only', field: 'Field staff' });
    assert.deepEqual([...ROLE_ORDER], ['admin', 'editor', 'viewer', 'field']);
    assert.deepEqual([...ROLE_ORDER].sort(), Object.values(ROLES).sort(), 'every role has a place');
    assert.deepEqual([...INVITE_ROLES], ['field', 'admin', 'editor'], 'the invite offers Website editor, not View only');
    assert.equal(roleLabels(['field', 'admin']), 'Admin, Field staff');
    assert.equal(roleLabels(['viewer', 'viewer']), 'View only');
    assert.equal(roleLabels(['editor', 'someday']), 'Website editor, someday');
    assert.equal(roleLabels(null), '');
  });

  test('an unknown capability name fails loudly when the route is declared', () => {
    assert.throws(() => requireCan('crm.exprot'), /Unknown capability/);
  });
});

// The guard middleware on its own: allowed, signed in without the capability (403
// as a page or JSON), and signed out (pages redirect to sign-in with next=, APIs 401).
describe('requireCan and requireRole responses', () => {
  const mini = express();
  mini.use((req, res, next) => {
    const role = req.get('X-Test-Role');
    req.user = role ? { id: 1, email: 'x@example.org', displayName: 'X', roles: role.split(',') } : null;
    next();
  });
  mini.get('/admin/export', requireCan('crm.export'), (req, res) => res.send('ok'));
  mini.get('/api/admin/export', requireCan('crm.export'), (req, res) => res.json({ ok: true }));
  mini.post('/admin/thing', requireRole('admin'), (req, res) => res.send('ok'));
  mini.use((err, req, res, next) => res.status(err.status ?? 500).send(err.code ?? 'error'));
  const r = supertest(mini);

  test('allowed', async () => {
    await r.get('/admin/export').set('X-Test-Role', 'admin').expect(200);
  });

  test('signed in without the capability: 403 page error or JSON', async () => {
    await r.get('/admin/export').set('X-Test-Role', 'editor').expect(403);
    const api = await r.get('/api/admin/export').set('X-Test-Role', 'viewer').expect(403);
    assert.deepEqual(api.body.error.code, 'forbidden');
  });

  test('not signed in: pages redirect to sign-in, APIs answer 401', async () => {
    await r.get('/admin/export?a=1').expect(303).expect('Location', '/login?next=%2Fadmin%2Fexport%3Fa%3D1');
    const api = await r.get('/api/admin/export').expect(401);
    assert.equal(api.body.error.code, 'unauthenticated');
    // A POST can't be returned to after sign-in, so no next= for it.
    await r.post('/admin/thing').expect(303).expect('Location', '/login');
  });
});
