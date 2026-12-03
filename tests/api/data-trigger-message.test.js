// Final polish D10/R34: the self-approval rule is now the trigger
// field_reports_self_approval_admin_only (a 23514 with that constraint name, replacing
// the CHECK field_reports_no_self_approval). Data → Tables turns the database's refusal
// into its plain sentence (src/services/data.js dbError), so a refusal that reaches the
// Tables screen reads in words, never as SQL. The error here is the database's own.
// Also R7: the Tables screen's contact wording no longer mentions merging.

// Set-up: one database with seed-demo.sql (for a project to attach entries to). The rows
// are written with the app's own pool (srca_app), so the trigger fires exactly as it
// would for the Data screen; dbError() is then called directly with the real error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const data = await import('../../src/services/data.js');
const { TABLES_BY_NAME } = await import('../../src/admin/tables.js');

// An entry waiting for review, sent by userId.
async function ownEntry(userId) {
  const project = await db('projects').first('id');
  const id = randomUUID();
  await db('field_reports').insert({ id, project_id: project.id, entry_type: 'visit', submitted_by: userId, device_created_at: new Date(), visit_date: '2026-11-01', gps_status: 'skipped', client_app_version: 'test' });
  return id;
}

test('a non-admin approving their own entry: the trigger’s 23514 becomes the Tables sentence', async () => {
  const editor = await signedInCookie(['editor', 'field']);
  const id = await ownEntry(editor.id);
  let err;
  try {
    await db('field_reports').where({ id }).update({ status: 'approved', reviewed_by: editor.id, reviewed_at: new Date() });
  } catch (e) {
    err = e;
  }
  assert.equal(err?.code, '23514');
  assert.equal(err?.constraint, 'field_reports_self_approval_admin_only');
  const out = data.dbError(TABLES_BY_NAME.get('field_reports'), err);
  assert.equal(out.status, 422);
  assert.equal(out.message, 'Only an admin can approve an entry they sent themselves.');
  assert.deepEqual(out.details.fields, [{ path: '_form', message: out.message }]);
  assert.doesNotMatch(out.message, /update|field_reports|constraint/i, 'no SQL in the words');
});

test('an admin may approve their own entry (the trigger allows it)', async () => {
  const admin = await signedInCookie(['admin']);
  const id = await ownEntry(admin.id);
  await db('field_reports').where({ id }).update({ status: 'approved', reviewed_by: admin.id, reviewed_at: new Date() });
  assert.equal((await db('field_reports').where({ id }).first('status')).status, 'approved');
});

test('the old CHECK’s name still reads in words (history, an older database)', () => {
  const out = data.dbError(TABLES_BY_NAME.get('field_reports'), { code: '23514', constraint: 'field_reports_no_self_approval' });
  assert.equal(out.message, 'Nobody can approve their own field entry.');
});

test('the Tables screen’s contact wording no longer mentions merging (R7)', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/services/data.js', import.meta.url), 'utf8');
  const line = /const VIEW_ONLY_CRM = '([^']+)'/.exec(source)?.[1];
  assert.match(line, /^Change contacts in Inquiries → Contacts/);
  assert.doesNotMatch(line, /merge/i);
  assert.doesNotMatch(source, /merges keep/);
});
