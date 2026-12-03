// Team → Field app help (brief §2.6): the Contact us messages from the field app, admin
// side. The list (pinned first, then New, then newest), a message's panel (who, message,
// phone, picture, when, status), Reply by email (signed with the sender's name; nothing
// saved when the email fails), Mark as answered / new, the tab's count, and admins only.
// Final polish R24: the whole row opens the message in the full-screen dialog, Send new
// invite is gone (a link to the person in People instead), Mark as unread and Pin are
// shared by the team, and an unsent reply is kept on the server as its author's own
// draft. Messages are inserted the way the field app's intake stores them (the intake
// itself is the field app's test).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). The admin signs in through the real pages (signIn(): sign-in form, then
// the MFA code), so the session and CSRF token are real. Email goes to a stand-in SES
// client that records each message; setting failNext makes the next send throw, to prove
// a failed reply stores nothing. Messages are inserted straight into
// field_help_messages, as the field app's intake would leave them.
// Why it matters: Contact us is how a field worker who is locked out or stuck reaches
// SRCA. A reply must really reach them before the message counts as answered, and only
// admins (who manage accounts) may read these messages, which can hold phone numbers.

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

// A user with these roles, signed in through the real sign-in and MFA pages.
async function person(roles, opts = {}) {
  const user = await createUser({ roles, ...opts });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}
let seq = 0;
// A Contact us message from the field worker, inserted as the intake stores it.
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
// Audit rows for one action on one entity, oldest first.
const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');

let admin;
let worker;
before(async () => {
  admin = await person(['admin']);
  worker = await createUser({ roles: ['field'], displayName: 'John Kiko', mfa: false, email: `john-${process.pid}@solomonriseandcare.org` });
});

// Field app help is for admins only: Website editors and viewers get 403.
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
      for (const [path, body] of [['draft', { body: 'Hi' }], ['read', { read: '0' }], ['pin', { pin: '1' }]]) {
        await a.post(`/admin/team/help/${id}/${path}`).type('form').send({ _csrf: csrfFrom(page.text), ...body }).expect(403);
      }
    }
    assert.equal(await db('field_help_reply_drafts').where({ message_id: id }).first(), undefined);
  });
});

// The list order (pinned, then New, then newest) and what one message shows.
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
    // R24: Send new invite is gone; the person is one link away in People.
    assert.doesNotMatch(section, /Send new invite|new-link|\?help=/);
    assert.match(section, new RegExp(`<a href="/admin/team\\?person=${worker.id}#person">See John Kiko in People</a>`));
    assert.match(section, /Reply by email to/);
    assert.match(section, />Mark as answered</);
    assert.match(section, />Mark as unread</);
    assert.match(section, /><svg class="button__icon"[^>]*><use href="#i-pin"><\/use><\/svg>Pin</);

    // R24: the whole row is the link (the overlay is on the <a>), and it opens the
    // full-screen dialog from the panel address; the server panel stays for no-JS.
    const row = new RegExp(`<li class="item-list__item team-help-row[^"]*" data-help-id="${newest}">[\\s\\S]*?</li>`).exec(res.text)?.[0] ?? '';
    assert.match(row, new RegExp(`<a class="team-help-row__link" href="/admin/team/help\\?message=${newest}#message" data-dialog-link="help-dialog" data-dialog-src="/admin/team/help/${newest}/panel">John Kiko</a>`));
    assert.match(row, /<span class="badge badge--dark">Unread<\/span>/, 'not opened yet');
    assert.match(res.text, /<dialog class="detail-dialog detail-dialog--full" id="help-dialog" aria-labelledby="help-dialog-label" data-detail-dialog data-param="message" data-src-template="\/admin\/team\/help\/\{id\}\/panel" data-list-href="\/admin\/team\/help">/);
    assert.match(res.text, /id="message" data-panel data-dialog-panel="help-dialog"/);
    assert.match(res.text, /<script type="module" src="\/js\/admin\/detail-dialog\.js\?v=[0-9a-f]+"><\/script>/);
    assert.doesNotMatch(res.text, /split-panel\.js/);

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

// Reply sends the email first and stores the reply only once it was sent, so the list
// never claims an answer nobody received.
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

  test('Send new invite no longer starts from a message: People’s own page, and the message stays as it was (R24)', async () => {
    const id = await message(worker.id);
    const confirmPage = await admin.a.get(`/admin/team/${worker.id}/new-link?help=${id}`).expect(200);
    assert.doesNotMatch(confirmPage.text, /name="help"/);
    assert.match(confirmPage.text, new RegExp(`href="/admin/team\\?person=${worker.id}#person">Cancel`));
    const res = await admin.a.post(`/admin/team/${worker.id}/new-link`).type('form').send({ _csrf: csrfFrom(confirmPage.text), help: id }).expect(303);
    assert.equal(res.headers.location, `/admin/team?person=${worker.id}#person`);
    assert.equal((await db('field_help_messages').where({ id }).first()).status, 'new');
    assert.equal((await auditRows('field_help.status', id)).length, 0);
  });
});

// ---------------------------------------------------------------------------------
// Final polish R24: read and unread, Pin, and reply drafts per author

// Read state and Pin are shared by the whole team (R24): one admin's action is what
// everyone sees, so two people don't answer the same message.
describe('Mark as unread and Pin, shared by the team (R24)', () => {
  test('opening a message marks it read for everyone; Mark as unread goes back to the list, where it stays unread', async () => {
    const id = await message(worker.id);
    const other = await person(['admin']);
    assert.equal((await db('field_help_messages').where({ id }).first()).read_at, null);
    const list = await admin.a.get('/admin/team/help').expect(200);
    assert.match(new RegExp(`<li class="([^"]*)" data-help-id="${id}">`).exec(list.text)?.[1] ?? '', /\bis-unread\b/, 'a new message is unread');
    await admin.a.get(`/admin/team/help/${id}/panel`).expect(200);
    const opened = await db('field_help_messages').where({ id }).first();
    assert.ok(opened.read_at);
    assert.equal(opened.read_by, admin.user.id);
    const seen = await other.a.get('/admin/team/help').expect(200);
    const row = new RegExp(`<li class="([^"]*)" data-help-id="${id}">`).exec(seen.text)?.[1] ?? '';
    assert.doesNotMatch(row, /is-unread/, 'read for the whole team');

    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    const res = await admin.a.post(`/admin/team/help/${id}/read`).type('form').send({ _csrf: csrfFrom(page.text), read: '0' }).expect(303);
    assert.equal(res.headers.location, '/admin/team/help', 'back to the list, so reopening does not mark it read again');
    assert.equal((await db('field_help_messages').where({ id }).first()).read_at, null);
    const back = await admin.a.get('/admin/team/help').expect(200);
    assert.match(back.text, /Marked as unread\./);
    const unreadRow = new RegExp(`<li class="([^"]*)" data-help-id="${id}">[\\s\\S]*?</li>`).exec(back.text);
    assert.match(unreadRow[1], /is-unread/);
    assert.match(unreadRow[0], /<span class="badge badge--dark">Unread<\/span>/, 'the word, not only bold');
    assert.equal((await db('field_help_messages').where({ id }).first()).read_at, null, 'the list does not mark it read');
    // A reply marks it read too.
    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(page.text), body: 'Sorted.' }).expect(303);
    assert.ok((await db('field_help_messages').where({ id }).first()).read_at);
  });

  test('Pin puts a message first, with a Pinned badge, for everyone; Unpin puts it back; neither is audited', async () => {
    await db('field_help_messages').update({ pinned_at: null, pinned_by: null });
    const old = await message(worker.id, { status: 'answered', answered_at: new Date(), answered_by: admin.user.id, received_at: new Date(Date.now() - 86_400_000) });
    const fresh = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${old}`).expect(200);
    const res = await admin.a.post(`/admin/team/help/${old}/pin`).type('form').send({ _csrf: csrfFrom(page.text), pin: '1' }).expect(303);
    assert.equal(res.headers.location, `/admin/team/help?message=${old}#message`);
    const pinned = await db('field_help_messages').where({ id: old }).first();
    assert.ok(pinned.pinned_at);
    assert.equal(pinned.pinned_by, admin.user.id);
    const other = await person(['admin']);
    const list = await other.a.get('/admin/team/help').expect(200);
    const order = [...list.text.matchAll(/data-help-id="([0-9a-f-]{36})"/g)].map((m) => m[1]);
    assert.ok(order.indexOf(old) < order.indexOf(fresh), 'the pinned (answered, older) message comes before a New one');
    assert.equal(order[0], old);
    const row = new RegExp(`data-help-id="${old}">[\\s\\S]*?</li>`).exec(list.text)[0];
    assert.match(row, /<use href="#i-pin"><\/use><\/svg>Pinned<\/span>/);
    const shown = await other.a.get(`/admin/team/help?message=${old}`).expect(200);
    assert.match(shown.text, />Unpin</);
    assert.match(shown.text, /Pinned by /);
    await other.a.post(`/admin/team/help/${old}/pin`).type('form').send({ _csrf: csrfFrom(shown.text), pin: '0' }).expect(303);
    assert.equal((await db('field_help_messages').where({ id: old }).first()).pinned_at, null);
    const audited = await db('audit_log').where({ entity_id: old }).whereNot('action', 'like', 'field_help.status%');
    assert.deepEqual(audited.map((r) => r.action), [], 'pin and read are not audited (D9)');
  });
});

// An unsent reply is saved on the server as its author's own draft, so closing the
// dialog loses nothing. Another admin never sees or overwrites it.
describe('reply drafts, per author, on the server (R24)', () => {
  const json = (who, id, body, token) => who.a.post(`/admin/team/help/${id}/draft`).set('X-CSRF-Token', token).send({ body });

  test('typed and not sent is kept as the author’s draft: the box starts from it, the row says Draft, only for its author', async () => {
    const id = await message(worker.id);
    const other = await person(['admin']);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    const token = csrfFrom(page.text);
    const saved = await json(admin, id, 'Half a reply about the new link', token).expect(200);
    assert.deepEqual(saved.body, { saved: true, deleted: false, replied: false });
    const row = await db('field_help_reply_drafts').where({ message_id: id, author_id: admin.user.id }).first();
    assert.equal(row.body, 'Half a reply about the new link');

    const again = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    assert.match(again.text, />Half a reply about the new link<\/textarea>/);
    const frag = await admin.a.get(`/admin/team/help/${id}/panel`).expect(200);
    assert.match(frag.text, />Half a reply about the new link<\/textarea>/);
    assert.match(frag.text, new RegExp(`data-draft-url="/admin/team/help/${id}/draft"`));
    const mine = new RegExp(`data-help-id="${id}">[\\s\\S]*?</li>`).exec((await admin.a.get('/admin/team/help').expect(200)).text)[0];
    assert.match(mine, /<use href="#i-draft"><\/use><\/svg>Draft<\/span>/);

    // Another admin never sees it: not in the box, not on the row.
    const theirs = await other.a.get(`/admin/team/help?message=${id}`).expect(200);
    assert.doesNotMatch(theirs.text, /Half a reply/);
    assert.doesNotMatch(new RegExp(`data-help-id="${id}">[\\s\\S]*?</li>`).exec((await other.a.get('/admin/team/help').expect(200)).text)[0], />Draft</);
    const theirFrag = await other.a.get(`/admin/team/help/${id}/panel`).expect(200);
    assert.doesNotMatch(theirFrag.text, /Half a reply/);
    // Their own draft is their own row; it does not overwrite the first.
    const otherToken = csrfFrom(theirs.text);
    await json(other, id, 'A different draft', otherToken).expect(200);
    assert.equal((await db('field_help_reply_drafts').where({ message_id: id, author_id: admin.user.id }).first()).body, 'Half a reply about the new link');
    assert.equal(Number((await db('field_help_reply_drafts').where({ message_id: id }).count({ n: '*' }))[0].n), 2);

    // Sending the reply deletes its author's draft in the same transaction; the other stays.
    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: token, body: 'Here is the full reply.' }).expect(303);
    assert.equal(await db('field_help_reply_drafts').where({ message_id: id, author_id: admin.user.id }).first(), undefined);
    assert.ok(await db('field_help_reply_drafts').where({ message_id: id, author_id: other.user.id }).first());
    const after = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    assert.match(after.text, /data-help-draft><\/textarea>/, 'the box is empty again');
    assert.equal((await db('audit_log').where({ entity_id: id, action: 'field_help.draft' })).length, 0);
  });

  test('a save that arrives after its author replied is dropped: a sent reply never comes back as a draft (review nit)', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    const token = csrfFrom(page.text);
    // The page says which reply it last showed (none yet), and the outcome line is a status message.
    assert.match(page.text, /<input type="hidden" name="after_reply" value="0">/);
    assert.match(page.text, /<span class="muted team-help__draft-status" role="status" aria-live="polite" data-draft-status>/);
    const send = (body, afterReply) => admin.a.post(`/admin/team/help/${id}/draft`).set('X-CSRF-Token', token).send({ body, after_reply: afterReply });

    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: token, body: 'The reply as sent.' }).expect(303);
    // The autosave that was in flight when Send reply was pressed lands now.
    const late = await send('The reply as sent.', '0').expect(200);
    assert.deepEqual(late.body, { saved: false, deleted: false, replied: true });
    assert.equal(await db('field_help_reply_drafts').where({ message_id: id, author_id: admin.user.id }).first(), undefined);
    // So does a late beacon, and the no-JS Save draft says why nothing was kept.
    await admin.a.post(`/admin/team/help/${id}/draft`).type('form').send({ _csrf: token, body: 'The reply as sent.', beacon: '1', after_reply: '0' }).expect(204);
    const noJs = await admin.a.post(`/admin/team/help/${id}/draft`).type('form').send({ _csrf: token, body: 'The reply as sent.', after_reply: '0' }).expect(303);
    const shown = await admin.a.get(noJs.headers.location).expect(200);
    assert.match(shown.text, /You have replied since this page was opened, so no draft was kept\./);
    assert.equal(await db('field_help_reply_drafts').where({ message_id: id, author_id: admin.user.id }).first(), undefined);
    assert.doesNotMatch(shown.text, /The reply as sent\.<\/textarea>/);

    // The page after the reply shows it, so a new draft from there is kept.
    const reply = await db('field_help_replies').where({ message_id: id }).first('id');
    assert.match(shown.text, new RegExp(`<input type="hidden" name="after_reply" value="${reply.id}">`));
    const next = await send('A follow-up I have not sent', String(reply.id)).expect(200);
    assert.deepEqual(next.body, { saved: true, deleted: false, replied: false });
    // Another admin's reply does not stop this author's draft.
    const other = await person(['admin']);
    const otherPage = await other.a.get(`/admin/team/help?message=${id}`).expect(200);
    await other.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: csrfFrom(otherPage.text), body: 'Theirs.' }).expect(303);
    await send('A follow-up, still not sent', String(reply.id)).expect(200, { saved: true, deleted: false, replied: false });
  });

  test('an empty box deletes the draft; more than 5,000 characters is refused; a failed reply keeps the draft', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    const token = csrfFrom(page.text);
    await json(admin, id, 'Something', token).expect(200);
    const del = await json(admin, id, '   ', token).expect(200);
    assert.deepEqual(del.body, { saved: false, deleted: true, replied: false });
    assert.equal(await db('field_help_reply_drafts').where({ message_id: id }).first(), undefined);
    const long = await json(admin, id, 'x'.repeat(5001), token).expect(422);
    assert.equal(long.body.error.code, 'invalid_input');
    await json(admin, id, 'y'.repeat(5000), token).expect(200);
    await json(admin, randomUUID(), 'Nobody', token).expect(404);
    await json(admin, 'not-a-uuid', 'Nobody', token).expect(404);

    await json(admin, id, 'Keep me', token).expect(200);
    failNext = true;
    await admin.a.post(`/admin/team/help/${id}/reply`).type('form').send({ _csrf: token, body: 'Keep me' }).expect(502);
    assert.equal((await db('field_help_reply_drafts').where({ message_id: id }).first()).body, 'Keep me', 'nothing sent, so the draft stays');
  });

  test('without JavaScript: Save draft posts the form and comes back to the message; sendBeacon carries _csrf in the body', async () => {
    const id = await message(worker.id);
    const page = await admin.a.get(`/admin/team/help?message=${id}`).expect(200);
    assert.match(page.text, new RegExp(`<button type="submit" class="button" formaction="/admin/team/help/${id}/draft" formnovalidate>Save draft</button>`));
    const token = csrfFrom(page.text);
    const res = await admin.a.post(`/admin/team/help/${id}/draft`).type('form').send({ _csrf: token, body: 'Typed without scripts' }).expect(303);
    assert.equal(res.headers.location, `/admin/team/help?message=${id}#message`);
    const shown = await admin.a.get(res.headers.location).expect(200);
    assert.match(shown.text, /Draft saved\. Only you can see it\./);
    assert.match(shown.text, />Typed without scripts<\/textarea>/);

    await admin.a.post(`/admin/team/help/${id}/draft`).type('form').send({ _csrf: token, body: 'From the beacon', beacon: '1' }).expect(204);
    assert.equal((await db('field_help_reply_drafts').where({ message_id: id }).first()).body, 'From the beacon');
    // A beacon without the token is refused like any other form.
    const bare = await admin.a.post(`/admin/team/help/${id}/draft`).type('form').send({ body: 'Forged', beacon: '1' }).expect(403);
    assert.equal(bare.status, 403);
    const foreign = await admin.a.post(`/admin/team/help/${id}/draft`).set('Origin', 'https://evil.example').type('form').send({ _csrf: token, body: 'Forged', beacon: '1' });
    assert.equal(foreign.status, 403);
    assert.equal((await db('field_help_reply_drafts').where({ message_id: id }).first()).body, 'From the beacon');
  });

  test('another admin cannot read or overwrite a draft through the service either', async () => {
    const id = await message(worker.id);
    const other = await createUser({ roles: ['admin'] });
    await help.saveHelpDraft(id, 'Mine only', { user: { id: admin.user.id } });
    const theirs = await help.getHelpMessage(id, { userId: other.id });
    assert.equal(theirs.draft, null);
    const mine = await help.getHelpMessage(id, { userId: admin.user.id });
    assert.equal(mine.draft, 'Mine only');
    await help.saveHelpDraft(id, '', { user: { id: other.id } });
    assert.equal((await help.getHelpMessage(id, { userId: admin.user.id })).draft, 'Mine only');
    const listed = await help.listHelpMessages({ userId: other.id });
    assert.equal(listed.rows.find((r) => r.id === id).hasDraft, false);
  });
});
