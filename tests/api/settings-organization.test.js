// Settings → Organization (brief §2.11; admins only): the team inbox, audited as
// settings.update; empty means no team inbox; none of the settings removed from the
// screen is offered; the notes point to Inquiries and Website.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { getSetting, setSetting } = await import('../../src/services/settings.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, get: (url) => request.get(url).set('Cookie', cookie), form: (url, body) => request.post(url).set('Cookie', cookie).set('X-CSRF-Token', res.body.csrfToken).type('form').send(body) };
}

after(() => setSetting('notification_email', null, null).catch(() => {}));

describe('Organization', () => {
  test('admins only', async () => {
    for (const roles of [['editor'], ['viewer']]) {
      const who = await session(roles);
      await who.get('/admin/settings/organization').expect(403);
      await who.form('/admin/settings/organization', { notification_email: 'x@example.org' }).expect(403);
    }
  });

  test('the team inbox is saved and audited; a bad address is refused; empty means none', async () => {
    const admin = await session(['admin']);
    const page = await admin.get('/admin/settings/organization').expect(200);
    assert.match(page.text, /<label class="field__label" for="set-inbox">Team inbox<\/label>/);
    assert.match(page.text, /signature and the words of every automatic email are in <a href="\/admin\/inquiries\/emails">Inquiries → Automatic emails<\/a>/);
    assert.match(page.text, /Give online button’s link is on the Donate page, in <a href="\/admin\/website">Website<\/a>/);
    // Final polish R8: the reply settings moved here (as autoReply / replyWithin, see
    // tests/api/inbox-archive-insights.test.js); the rest stay off the screen.
    assert.match(page.text, /name="autoReply"/);
    assert.match(page.text, /name="replyWithin"/);
    for (const removed of ['show_example_data', 'staff_time_zone', 'business_days', 'field_photo', 'field_upcoming_days', 'field_wifi_only_default', 'require_mfa_for_field', 'online_giving_link', 'require_publish_approval']) {
      assert.doesNotMatch(page.text, new RegExp(`name="${removed}`), `${removed} is not on the screen`);
    }

    await admin.form('/admin/settings/organization', { notification_email: 'contact@solomonriseandcare.org' }).expect(303).expect('Location', '/admin/settings/organization');
    assert.equal(await getSetting('notification_email'), 'contact@solomonriseandcare.org');
    const row = await db('audit_log').where({ action: 'settings.update', entity_id: 'notification_email' }).orderBy('id', 'desc').first();
    assert.equal(row.actor_user_id, admin.id);
    assert.equal(row.after.notification_email, 'contact@solomonriseandcare.org');

    const bad = await admin.form('/admin/settings/organization', { notification_email: 'not an email' }).expect(422);
    assert.match(bad.text, /Enter an email address like name@example\.org\./);
    assert.equal(await getSetting('notification_email'), 'contact@solomonriseandcare.org');

    await admin.form('/admin/settings/organization', { notification_email: '' }).expect(303);
    assert.equal(await getSetting('notification_email'), null);
    const done = await admin.get('/admin/settings/organization').expect(200);
    assert.match(done.text, /No team inbox/);
  });
});
