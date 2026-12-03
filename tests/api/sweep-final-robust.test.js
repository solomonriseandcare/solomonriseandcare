// Regression tests for the final cross-cutting "robust" hunt (failure paths, double
// submits, races), 2026-12-03. Each describe block pins one confirmed finding:
//   - an admin POST with no form body answers 4xx, never a 500 (src/app.js);
// (The once-only submit guard itself is a browser behaviour: tests/e2e/sweep-final-robust.spec.js.)

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { agent, db } = await createTestApp({ files: ['seed-demo.sql'] });

const adminUser = await createUser({ roles: ['admin'] });
const admin = agent();
const { csrfToken } = await signIn(admin, adminUser);

// ---------------------------------------------------------------------------------

describe('an admin POST with no form body answers 4xx, not 500', () => {
  const paths = [];
  before(async () => {
    const project = await db('projects').whereNull('deleted_at').orderBy('id').first('id');
    const story = await db('stories').where({ project_id: project.id }).first('id');
    const entry = await db('field_reports').orderBy('created_at').first('id');
    const message = await db('inquiries').orderBy('id').first('id');
    assert.ok(project && entry && message, 'the demo seed has a project, an entry and a message');
    paths.push(
      `/admin/projects/${project.id}`,
      `/admin/projects/${project.id}/business`,
      `/admin/projects/${project.id}/business/details`,
      `/admin/projects/${project.id}/stories`,
      `/admin/entries/${entry.id}/conflicts/1`,
      `/admin/entries/${entry.id}/photos/1`,
      `/admin/inquiries/messages/${message.id}/reply`,
      `/admin/inquiries/messages/${message.id}/answered`,
      `/admin/inquiries/messages/${message.id}/status`,
      `/admin/inquiries/messages/${message.id}/move`,
    );
    if (story) paths.push(`/admin/projects/${project.id}/stories/${story.id}`);
  });

  test('no body at all (only the X-CSRF-Token header)', async () => {
    for (const path of paths) {
      const res = await admin.post(path).set('X-CSRF-Token', csrfToken);
      assert.ok(res.status < 500, `${path} answered ${res.status}`);
    }
  });

  test('a text/plain body, which no parser reads', async () => {
    for (const path of paths) {
      const res = await admin.post(path).set('X-CSRF-Token', csrfToken).set('Content-Type', 'text/plain').send('name=x');
      assert.ok(res.status < 500, `${path} answered ${res.status}`);
    }
  });
});
