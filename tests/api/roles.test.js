// Role limits (§4, §21.1 #4) as far as phase 1 has routes: who may open the admin, an
// admin-only API, and the capability map every later route uses through requireCan.
// Data-level rules (own entries, assigned projects) are tested with their features.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { agent } = await createTestApp();
const { can, capabilitiesOf, CAPABILITIES } = await import('../../src/middleware/roles.js');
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

  test('an editor cannot export the CRM or see the audit log', () => {
    assert.equal(can(u('editor'), 'crm.export'), false);
    assert.equal(can(u('editor'), 'audit.view'), false);
    assert.equal(can(u('editor'), 'team.manage'), false);
    assert.equal(can(u('editor'), 'crm.edit'), true);
    assert.equal(can(u('editor'), 'entries.review'), true);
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
  });

  test('an unknown capability name fails loudly when the route is declared', () => {
    assert.throws(() => requireCan('crm.exprot'), /Unknown capability/);
  });
});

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
