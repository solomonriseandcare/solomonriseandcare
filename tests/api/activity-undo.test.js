// Undo from Activity history with the website editor's real undo service
// (src/services/website-undo.js, brief §2.8): publish a text twice, undo the second
// from its Activity entry, and the first is live again. Skipped in a tree without the
// service (the Activity screen then says Undo is not available yet; activity-panel.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const HAS_UNDO = existsSync(new URL('../../src/services/website-undo.js', import.meta.url));
const KEY = 'accessibility.hero.title';

test('an editor undoes a published text from its Activity entry', { skip: !HAS_UNDO && 'no website undo service in this tree' }, async () => {
  const { request, db } = await createTestApp();
  const cms = await import('../../src/services/cms.js');
  const versions = await import('../../src/services/versions.js');
  await cms.syncRegistry();
  const { id, cookie } = await signedInCookie(['editor']);
  const csrf = (await request.get('/api/auth/session').set('Cookie', cookie).expect(200)).body.csrfToken;
  const user = { id, roles: ['editor'] };
  const block = await db('content_blocks').where({ key: KEY }).first('id');
  const live = async () => (await db('content_blocks as b').join('content_versions as v', 'v.id', 'b.published_version_id').where('b.id', block.id).first('v.text_value')).text_value;

  await versions.saveDraft('content_block', block.id, { textValue: 'First words' }, { user });
  await versions.publish('content_block', block.id, { user });
  await versions.saveDraft('content_block', block.id, { textValue: 'Second words' }, { user });
  await versions.publish('content_block', block.id, { user });
  assert.equal(await live(), 'Second words');
  const change = await db('audit_log').where({ action: 'content.publish', entity_id: String(block.id) }).orderBy('id', 'desc').first('id');

  const panel = await request.get(`/admin/activity/${change.id}/panel`).set('Cookie', cookie).expect(200);
  assert.match(panel.text, /First words/);
  assert.match(panel.text, /Second words/);
  assert.match(panel.text, />Undo this change</);
  await request.post(`/admin/activity/${change.id}/undo`).set('Cookie', cookie).set('X-CSRF-Token', csrf).type('form').send({}).expect(303);
  assert.equal(await live(), 'First words');
  const after = await request.get(`/admin/activity?entry=${change.id}`).set('Cookie', cookie).expect(200);
  assert.doesNotMatch(after.text, /<p class="toast__text">[^<]*(error|couldn)/i);
});
