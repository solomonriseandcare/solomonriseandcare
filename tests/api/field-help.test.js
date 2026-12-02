// Team → Field app help (brief §2.6): the Contact us messages from the field app, admin
// side. The list (New first, then newest), a message's panel (who, message, phone,
// picture, when, status), Reply by email (signed with the sender's name; nothing saved
// when the email fails), Mark as answered / new, Send new invite from a message (which
// answers it), the tab's count, and admins only. Messages are inserted the way the field
// app's intake stores them (the intake itself is the field app's test).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { agent, db } = await createTestApp();
const email = await import('../../src/services/email.js');
const help = await import('../../src/services/field-help.js');

const sent = [];
let failNext = false;
before(() =>
  email.setEmailTransportForTests({
    mode: 'ses',
    sesClient: {
      async send(cmd) {
        if (failNext) {
          failNext = false;
          throw new Error('SES is down');
        }
        sent.push(cmd.input);
        return { MessageId: `test-${sent.length}` };
      },
    },
  }),
);
after(() => email.setEmailTransportForTests());

async function person(roles, opts = {}) {
  const user = await createUser({ roles, ...opts });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}
let seq = 0;
async function message(userId, over = {}) {
  const id = randomUUID();
  await db('field_help_messages').insert({
    id,
    user_id: userId,
    message: `I forgot my password. Can you send a new link? (${++seq})`,
    phone: '+677 745 1123',
    device_created_at: new Date(Date.now() - 60_000),
    client_app_version: 'test',
    ...over,
  });
  return id;
}
const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');

let admin;
let worker;
before(async () => {
  admin = await person(['admin']);
  worker = await createUser({ roles: ['field'], displayName: 'John Kiko', mfa: false, email: `john-${process.pid}@solomonriseandcare.org` });
});

describe('who can open it', () => {
  test('admins only', async () => {
    const id = await message(worker.id);
    for (const roles of [['editor'], ['viewer']]) {
      const { a } = await person(roles);
      await a.get('/admin/team/help').expect(403);
      await a.get(`/admin/team/help/${id}/panel`).expect(403);
      const page = await a.get('/admin/settings').expect(200);
      await a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'Hi' }).expect(403);
      await a.post(`/admin/team/help/${id}/status`).type('form').send({ _csrf: csrfFrom(page.text), status: 'answered' }).expect(403);
    }
  });
});

describe('the list and a message', () => {
  test('New first, then newest; the panel shows who, message, phone, picture, when and status', async () => {
    const answered = await message(worker.id, { status: 'answered', answered_at: new Date(), answered_by: admin.user.id, message: 'The photo would not send' });
    const older = await message(worker.id, { received_at: new Date(Date.now() - 3_600_000) });
    const newest = await message(worker.id);
    const res = await admin.a.get('/admin/team/help').expect(200);
    const order = [...res.text.matchAll(/data-help-id="([0-9a-f-]{36})"/g)].map((m) => m[1]).filter((id) => [answered, older, newest].includes(id));
    assert.deepEqual(order, [newest, older, answered]);
    assert.match(res.text, /class="tabs__tab" href="\/admin\/team\/help" aria-current="page">Field app help ?<span class="tabs__count" aria-hidden="true">\d+<\/span>/);
    assert.match(res.text, /“I forgot my password\./);
    assert.match(res.text, /\+677 745 1123/);

    const [m] = await db('media').insert({ id: randomUUID(), kind: 'help_picture', mime_type: 'image/jpeg', width: 640, height: 480, byte_size: 10, sha256: 'a'.repeat(64), keep_internal: true, review_status: 'rejected', uploaded_by: worker.id }).returning('id').catch(() => [null]);
    if (m) await db('field_help_messages').where({ id: newest }).update({ media_id: m.id });
    const panel = await admin.a.get(`/admin/team/help?message=${newest}`).expect(200);
    const section = /<section class="split__detail detail-panel team-panel" id="message"[\s\S]*?<\/section>/.exec(panel.text)[0];
    assert.match(section, /<h2 id="message-title"[^>]*>Message from John Kiko <span class="badge badge--new">New</);
    assert.match(section, /I forgot my password\. Can you send a new link\?/);
    assert.match(section, /href="tel:\+6777451123"/);
    assert.match(section, new RegExp(`mailto:${worker.email}`));
    if (m) assert.match(section, new RegExp(`<img class="team-help__picture" src="/media/${m.id}\\?size=thumb" alt="Picture sent with the message" width="640" height="480">`));
    assert.match(section, new RegExp(`href="/admin/team/${worker.id}/new-link\\?help=${newest}">Send new invite`));
    assert.match(section, /Reply by email to/);
    assert.match(section, />Mark as answered</);

    const frag = await admin.a.get(`/admin/team/help/${newest}/panel`).expect(200);
    assert.doesNotMatch(frag.text, /<html/);
    assert.match(frag.headers['cache-control'], /no-store/);
    await admin.a.get(`/admin/team/help/${randomUUID()}/panel`).expect(404);
    const missing = await admin.a.get(`/admin/team/help?message=${randomUUID()}`).expect(200);
    assert.match(missing.text, /That message was not found\./);
  });

  test('the count is the New messages; example ones only while example data shows', async () => {
    await db('field_help_messages').update({ status: 'answered', answered_at: db.fn.now() });
    assert.equal(await help.countNewHelpMessages(), 0);
    await message(worker.id);
    await message(worker.id, { is_example: true });
    assert.equal(await help.countNewHelpMessages(), 2);
    const { setSetting } = await import('../../src/services/settings.js');
    await setSetting('show_example_data', false, null);
    try {
      assert.equal(await help.countNewHelpMessages(), 1);
    } finally {
      await setSetting('show_example_data', true, null);
    }
  });
});

describe('Reply, status and Send new invite', () => {
  test('a reply is emailed first, then stored, answered and audited', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    const empty = await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: '   ' }).expect(422);
    assert.match(empty.text, /Write your reply\./);
    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'I sent you a new link.\nCheck your email.' }).expect(303).expect('Location', `/admin/team/help?message=${id}#message`);
    const reply = await db('field_help_replies').where({ message_id: id }).first();
    assert.equal(reply.body, 'I sent you a new link.\nCheck your email.');
    assert.equal(reply.author_id, admin.user.id);
    const log = await db('email_log').where({ id: reply.email_log_id }).first();
    assert.deepEqual([log.template_key, log.to_email, log.status], ['field_help_reply', worker.email, 'sent']);
    assert.match(sent.at(-1).Content.Simple.Body.Text.Data, /I sent you a new link\./);
    const row = await db('field_help_messages').where({ id }).first();
    assert.equal(row.status, 'answered');
    assert.equal(row.answered_by, admin.user.id);
    const [a] = await auditRows('field_help.reply', id);
    assert.equal(a.after.replyId, Number(reply.id));
    assert.ok(!JSON.stringify(a).includes('new link'), 'the reply text is not in the log');
    const shown = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    assert.match(shown.text, /Replies sent/);
    assert.match(shown.text, /Answered by /);
  });

  test('a second reply keeps who answered first; a hidden example message takes no reply or status', async () => {
    const id = await message(worker.id);
    const other = await person(['admin']);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'First answer.' }).expect(303);
    const first = await db('field_help_messages').where({ id }).first('answered_by', 'answered_at');
    const page2 = await other.a.get(`/admin/team/help?message=${id}`).expect(200);
    await other.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page2.text), body: 'And a follow-up.' }).expect(303);
    const after = await db('field_help_messages').where({ id }).first('answered_by', 'answered_at');
    assert.deepEqual([after.answered_by, after.answered_at.getTime()], [first.answered_by, first.answered_at.getTime()]);
    assert.equal((await db('field_help_replies').where({ message_id: id })).length, 2);

    const example = await message(worker.id, { is_example: true });
    const { setSetting } = await import('../../src/services/settings.js');
    await setSetting('show_example_data', false, null);
    try {
      const before = sent.length;
      await admin.a.post(`/admin/team/help/${example}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'Hello' }).expect(404);
      await admin.a.post(`/admin/team/help/${example}/status`).type('form').send({ _csrf: csrfFrom(page.text), status: 'answered' }).expect(404);
      assert.equal(sent.length, before, 'no email for a hidden example');
      assert.equal((await db('field_help_messages').where({ id: example }).first()).status, 'new');
    } finally {
      await setSetting('show_example_data', true, null);
    }
  });

  test('when the email fails, nothing is stored and the reply stays in the box', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    failNext = true;
    const res = await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'Please try again tomorrow.' }).expect(502);
    assert.match(res.text, /could not be sent, so nothing was saved/);
    assert.match(res.text, />Please try again tomorrow\.<\/textarea>/);
    assert.equal((await db('field_help_replies').where({ message_id: id })).length, 0);
    assert.equal((await db('field_help_messages').where({ id }).first()).status, 'new');
  });

  test('Mark as answered and as new, audited; the database keeps answered and its time together', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    await admin.a.post(`/admin/team/help/${id}/status`).type('form').send({ _csrf: csrfFrom(page.text), status: 'answered' }).expect(303);
    assert.equal((await db('field_help_messages').where({ id }).first()).status, 'answered');
    await admin.a.post(`/admin/team/help/${id}/status`).type('form').send({ _csrf: csrfFrom(page.text), status: 'new' }).expect(303);
    const row = await db('field_help_messages').where({ id }).first();
    assert.deepEqual([row.status, row.answered_by, row.answered_at], ['new', null, null]);
    const rows = await auditRows('field_help.status', id);
    assert.deepEqual(rows.map((r) => r.after.status), ['answered', 'new']);
    await assert.rejects(db('field_help_messages').where({ id }).update({ status: 'answered' }), /field_help_messages_answered_together/);
  });

  test('Send new invite from a message emails a new link and answers the message', async () => {
    const id = await message(worker.id);
    const confirmPage = await admin.a.get(`/admin/team/${worker.id}/new-link?help=${id}`).expect(200);
    assert.match(confirmPage.text, new RegExp(`name="help" value="${id}"`));
    assert.match(confirmPage.text, new RegExp(`href="/admin/team/help\\?message=${id}#message">Cancel`));
    const res = await admin.a.post(`/admin/team/${worker.id}/new-link`).type('form').send({ _csrf: csrfFrom(confirmPage.text), help: id }).expect(303);
    assert.equal(res.headers.location, `/admin/team/help?message=${id}#message`);
    const row = await db('field_help_messages').where({ id }).first();
    assert.equal(row.status, 'answered');
    const [a] = await auditRows('field_help.status', id);
    assert.equal(a.reason, 'Sent a new invite');
    assert.ok(await db('invites').where({ email: worker.email }).first(), 'a new sign-up link was made');
  });
});
