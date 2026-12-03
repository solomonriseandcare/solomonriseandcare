// Select more's server side (FINAL_POLISH_PROMPT D1, R3): src/admin/bulk.js. The map of
// every list's actions to their own capability and fresh-sign-in-code need, the form
// rules (ids of digits or UUIDs, at most 100, an allow-listed action), the fresh-code
// flow (a POST without the confirmation page or with an old code changes nothing), the
// per-item run and its status line. The lists' own routes are tested by their lanes;
// this file drives the helpers through a small Express app, with no database.

// What Select more is: on several admin lists, a person can tick rows and apply one
// action to all of them. src/admin/bulk.js is the shared part: which actions each list
// has, which capability each needs, when a fresh sign-in code is required, how the form
// is read, how items run one by one, and the summary line shown afterwards.
//
// Set-up: no database and no app. The last groups build a tiny Express app wired the way
// the real lists are, with the person's role and the age of their sign-in code passed
// in test headers (X-Test-Role, X-Test-Mfa-Age), so each rule can be hit directly.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';

const bulk = await import('../../src/admin/bulk.js');
const { HttpError } = await import('../../src/middleware/errors.js');
const { BULK_LISTS, BULK_MAX, FRESH_CODE, parseBulk, needsFreshCode, safeBulkBack, runBulk, bulkSummary, bulkRequest, freshCodeOk, finishBulk, bulkConfirmChoice, bulkBarLocals, confirmHref, confirmWords, bulkList } = bulk;

const u = (role) => ({ id: 1, email: `${role}@example.org`, displayName: role, roles: [role] });

// The whole map is pinned in one deepEqual, so changing who may do what to a list is a
// deliberate edit here as well as in bulk.js. The projects route adds its own rule on
// top of needsFreshCode (every Delete but a draft's asks for a code; see
// deleted-projects-review.test.js), so the count-of-one case below is the helper's
// default, not the whole story for All projects.
describe('the per-action capability and fresh-code map (D1)', () => {
  test('every list and action, with what it needs', () => {
    const map = Object.fromEntries(Object.entries(BULK_LISTS).map(([key, l]) => [key, Object.fromEntries(Object.entries(l.actions).map(([a, p]) => [a, [p.capability, p.freshCode]]))]));
    assert.deepEqual(map, {
      messages: { move: ['crm.edit', 'never'], archive: ['crm.edit', 'never'], unarchive: ['crm.edit', 'never'], delete: ['data.manage', 'always'] },
      contacts: { archive: ['crm.edit', 'never'], unarchive: ['crm.edit', 'never'], delete: ['data.manage', 'always'] },
      projects: { delete: ['projects.delete', 'many_or_published'] },
      'deleted-projects': { restore: ['projects.delete', 'never'], purge: ['projects.delete', 'always'] },
      problems: { close: ['board.manage', 'never'], archive: ['board.manage', 'never'], unarchive: ['board.manage', 'never'] },
    });
  });

  test('every list lives under /admin, and every capability exists in roles.js', async () => {
    const { CAPABILITIES } = await import('../../src/middleware/roles.js');
    for (const [key, l] of Object.entries(BULK_LISTS)) {
      assert.match(l.home, /^\/admin\/[a-z/]+$/, key);
      for (const [a, p] of Object.entries(l.actions)) {
        assert.ok(CAPABILITIES[p.capability], `${key}.${a}: ${p.capability}`);
        assert.ok(p.label && typeof p.done !== 'undefined', `${key}.${a} has words`);
        if (p.freshCode === FRESH_CODE.ALWAYS) assert.ok(p.page?.title && p.page?.button, `${key}.${a} has confirmation page words`);
      }
    }
    assert.throws(() => bulkList('nope'), /Unknown bulk list/);
    assert.throws(() => bulkList('__proto__'), /Unknown bulk list/);
  });

  test('a fresh code: always for permanent deletes; for All projects, more than one or any published', () => {
    const del = BULK_LISTS.projects.actions.delete;
    assert.equal(needsFreshCode(del, { count: 1 }), false, 'one unpublished project: the confirm dialog is enough');
    assert.equal(needsFreshCode(del, { count: 1, anyPublished: true }), true);
    assert.equal(needsFreshCode(del, { count: 2 }), true);
    assert.equal(needsFreshCode(BULK_LISTS.messages.actions.delete, { count: 1 }), true);
    assert.equal(needsFreshCode(BULK_LISTS.messages.actions.archive, { count: 100 }), false);
  });
});

// Everything in the form is untrusted: the action must be one the list offers (not a
// prototype key), ids must be digits or UUIDs and at most 100, and `back` may only be the
// list itself, never another site or screen (no open redirect).
describe('reading the form', () => {
  const messages = BULK_LISTS.messages;

  test('ids of digits, deduplicated, in the order given; the action from the list', () => {
    const out = parseBulk(messages, { action: 'archive', ids: ['12', '3', '12'] });
    assert.deepEqual(out.ids, ['12', '3']);
    assert.equal(out.action, 'archive');
    assert.equal(parseBulk(messages, { action: 'archive', ids: '7' }).ids.length, 1, 'one box arrives as a string');
    assert.deepEqual(parseBulk(messages, { action: 'archive' }).ids, [], 'nothing ticked is not an error here');
  });

  test('refused (422): an unknown action, an action of another list, prototype keys', () => {
    for (const action of ['explode', 'restore', 'purge', '__proto__', 'constructor', '', undefined, ['archive', 'nope']]) {
      assert.throws(() => parseBulk(messages, { action, ids: ['1'] }), (e) => e instanceof HttpError && e.status === 422, String(action));
    }
  });

  test('refused (422): non-numeric, SQL-ish, zero, negative, over-long, and 101 ids', () => {
    for (const ids of [['abc'], ['1 or 1=1'], ["1';drop table inquiries;--"], ['0'], ['-4'], ['1.5'], ['1'.repeat(16)], [{ a: 1 }]]) {
      assert.throws(() => parseBulk(messages, { action: 'archive', ids }), (e) => e.status === 422, JSON.stringify(ids));
    }
    const many = Array.from({ length: BULK_MAX + 1 }, (_, i) => String(i + 1));
    assert.throws(() => parseBulk(messages, { action: 'archive', ids: many }), (e) => e.status === 422 && /at most 100/.test(e.message));
    assert.equal(parseBulk(messages, { action: 'archive', ids: many.slice(0, BULK_MAX) }).ids.length, BULK_MAX);
  });

  test('Move needs where to: New, Replied or Spam', () => {
    assert.deepEqual(parseBulk(messages, { action: 'move', ids: ['1'], to: 'spam' }).params, { to: 'spam' });
    for (const to of [undefined, 'archived', 'SPAM', '']) assert.throws(() => parseBulk(messages, { action: 'move', ids: ['1'], to }), (e) => e.status === 422);
  });

  test('a UUID list takes UUIDs only', () => {
    const uuids = { home: '/admin/x', noun: ['thing', 'things'], ids: 'uuid', actions: { pin: { capability: 'crm.edit', freshCode: 'never' } } };
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    assert.deepEqual(parseBulk(uuids, { action: 'pin', ids: [id.toUpperCase(), id] }).ids, [id]);
    assert.throws(() => parseBulk(uuids, { action: 'pin', ids: ['12'] }), (e) => e.status === 422);
  });

  test('back: only the list itself (any filters), selection off; never another site or screen', () => {
    const l = BULK_LISTS.messages;
    assert.equal(safeBulkBack('/admin/inquiries?show=spam&kind=funder&select=1', l), '/admin/inquiries?show=spam&kind=funder');
    for (const bad of ['https://evil.example/admin/inquiries', '//evil.example', '/\\evil', '/admin/team', '/admin/inquiries/contacts', '/admin/inquiriesx', null, 7]) {
      assert.equal(safeBulkBack(bad, l), '/admin/inquiries', String(bad));
    }
  });

  test('the confirmation page address carries the action and ids, never a token', () => {
    const href = confirmHref('/admin/inquiries/bulk/confirm', { action: 'delete', ids: ['4', '9'], back: '/admin/inquiries?show=new' });
    assert.equal(href, '/admin/inquiries/bulk/confirm?action=delete&ids=4&ids=9&back=%2Fadmin%2Finquiries%3Fshow%3Dnew');
    assert.doesNotMatch(href, /csrf/i);
  });

  test('the confirmation page words', () => {
    assert.deepEqual(confirmWords({ list: BULK_LISTS.messages, policy: BULK_LISTS.messages.actions.delete, ids: ['1', '2', '3'] }).title, 'Delete 3 messages for good?');
    assert.deepEqual(confirmWords({ list: BULK_LISTS['deleted-projects'], policy: BULK_LISTS['deleted-projects'].actions.purge, ids: ['1'] }).button, 'Delete 1 project for good');
  });
});

// Each item runs on its own: a refusal from the item's service (an HttpError) skips just
// that item and is counted with its reason; an unexpected error stops the run, is
// logged, and the summary says how many were not tried.
describe('running the items and the status line', () => {
  const spam = BULK_LISTS.messages.actions.move;

  test('"3 moved to Spam. 1 skipped: already spam."', async () => {
    const results = await runBulk(['1', '2', '3', '4'], async (id) => (id === '3' ? { skipped: 'already spam' } : undefined));
    assert.deepEqual(bulkSummary(results, spam, { to: 'spam' }), { type: 'info', message: '3 moved to Spam. 1 skipped: already spam.' });
  });

  test('refusals thrown by the per-item service skip that item only, with their reason', async () => {
    const seen = [];
    const results = await runBulk(['1', '2', '3', '4', '5'], async (id) => {
      seen.push(id);
      if (id === '2' || id === '4') throw new HttpError(409, 'conflict', 'Already deleted.');
      if (id === '5') throw new HttpError(422, 'invalid_input', 'x', { reason: 'has university applications' });
    });
    assert.deepEqual(seen, ['1', '2', '3', '4', '5'], 'one refusal never stops the rest');
    assert.equal(bulkSummary(results, BULK_LISTS.contacts.actions.delete).message, '2 deleted. 3 skipped: 2 already deleted, 1 has university applications.');
  });

  test('all done is success; nothing done is an error', async () => {
    assert.deepEqual(bulkSummary(await runBulk(['1'], async () => {}), BULK_LISTS.problems.actions.close), { type: 'success', message: '1 closed.' });
    const none = await runBulk(['1'], async () => ({ skipped: 'already archived' }));
    assert.deepEqual(bulkSummary(none, BULK_LISTS.problems.actions.archive), { type: 'error', message: 'Nothing archived. 1 skipped: already archived.' });
  });

  test('an unexpected error stops the run: logged, the rest not tried', async () => {
    const logged = [];
    const seen = [];
    const results = await runBulk(
      ['1', '2', '3'],
      async (id) => {
        seen.push(id);
        if (id === '2') throw new Error('connection reset');
      },
      { log: { error: (o) => logged.push(o) } },
    );
    assert.deepEqual(seen, ['1', '2']);
    assert.equal(logged.length, 1);
    assert.deepEqual(bulkSummary(results, BULK_LISTS['deleted-projects'].actions.restore), { type: 'error', message: '1 restored. 1 skipped: something went wrong. 1 not tried. Please try again.' });
  });
});

// The fresh-code flow end to end: a delete from the bar only goes to the confirmation
// page; a direct POST with confirmed=1 still needs a code from the last 15 minutes.
describe('a list’s POST /bulk and GET confirmation page (through the helpers)', () => {
  // A list wired the way the lanes wire theirs. X-Test-Role picks the person,
  // X-Test-Mfa-Age how many minutes ago they entered their sign-in code.
  const done = [];
  const app = express();
  app.use(express.urlencoded({ extended: false, parameterLimit: 300 }));
  app.use((req, res, next) => {
    const role = req.get('X-Test-Role');
    req.user = role ? u(role) : null;
    const age = req.get('X-Test-Mfa-Age');
    req.session = { mfaAt: age == null ? undefined : Date.now() - Number(age) * 60_000 };
    next();
  });
  app.post('/admin/inquiries/bulk', bulkRequest('messages'), async (req, res) => {
    if (!freshCodeOk(req, res, { needed: needsFreshCode(req.bulk.policy, { count: req.bulk.ids.length }) })) return;
    const results = await bulk.runBulk(req.bulk.ids, async (id) => {
      done.push(`${req.bulk.action}:${id}`);
    });
    res.set('X-Flash', JSON.stringify(bulkSummary(results, req.bulk.policy, req.bulk.params)));
    finishBulk(req, res, results);
  });
  app.get('/admin/inquiries/bulk/confirm', (req, res, next) => {
    try {
      const choice = bulkConfirmChoice(req, 'messages');
      res.json({ ids: choice.ids, action: choice.action, back: choice.back, title: choice.words.title });
    } catch (err) {
      next(err);
    }
  });
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ code: err.code ?? 'error', message: err.message }));
  const r = supertest(app);
  const post = (role, body, mfaAge) => {
    const t = r.post('/admin/inquiries/bulk').type('form').set('X-Test-Role', role);
    if (mfaAge != null) t.set('X-Test-Mfa-Age', String(mfaAge));
    return t.send(body);
  };

  // R23: no role holds crm.edit without data.manage any more (the Website editor lost
  // crm.edit), so the role that lacks the capability here is the Website editor.
  test('an action the person’s role does not cover: 403 before any item runs (a Website editor sends delete)', async () => {
    done.length = 0;
    const res = await post('editor', 'action=delete&ids=1&ids=2&confirmed=1', 1).expect(403);
    assert.equal(res.body.code, 'forbidden');
    await post('viewer', 'action=archive&ids=1').expect(403);
    await post('field', 'action=move&to=spam&ids=1').expect(403);
    assert.deepEqual(done, []);
  });

  test('an unknown action, 101 ids or bad ids: 422, nothing done', async () => {
    done.length = 0;
    await post('admin', 'action=purge&ids=1').expect(422);
    await post('admin', `action=archive&${Array.from({ length: 101 }, (_, i) => `ids=${i + 1}`).join('&')}`).expect(422);
    await post('admin', 'action=archive&ids=1%20or%201%3D1').expect(422);
    assert.deepEqual(done, []);
  });

  test('nothing ticked: back to the list with a message', async () => {
    const res = await post('admin', 'action=archive&back=%2Fadmin%2Finquiries%3Fshow%3Dnew%26select%3D1').expect(303);
    assert.equal(res.headers.location, '/admin/inquiries?show=new');
  });

  test('an action without a fresh code runs each item and goes back, selection off, with the summary', async () => {
    done.length = 0;
    const res = await post('admin', 'action=move&to=replied&ids=5&ids=6&back=%2Fadmin%2Finquiries%3Fselect%3D1').expect(303);
    assert.equal(res.headers.location, '/admin/inquiries');
    assert.deepEqual(done, ['move:5', 'move:6']);
    assert.deepEqual(JSON.parse(res.headers['x-flash']), { type: 'success', message: '2 moved to Replied.' });
  });

  test('Delete from the bar goes to the confirmation page; nothing deleted', async () => {
    done.length = 0;
    const res = await post('admin', 'action=delete&ids=8&ids=9&back=%2Fadmin%2Finquiries%3Fshow%3Dspam', 1).expect(303);
    assert.equal(res.headers.location, '/admin/inquiries/bulk/confirm?action=delete&ids=8&ids=9&back=%2Fadmin%2Finquiries%3Fshow%3Dspam');
    assert.deepEqual(done, []);
  });

  test('a direct POST of delete with a stale code (CSRF token valid): 303 to /mfa, nothing deleted', async () => {
    done.length = 0;
    const stale = await post('admin', 'action=delete&ids=8&confirmed=1', 16).set('Referer', 'http://127.0.0.1/admin/inquiries/bulk/confirm?action=delete&ids=8');
    assert.equal(stale.status, 303);
    assert.match(stale.headers.location, /^\/mfa\?next=/);
    const never = await post('admin', 'action=delete&ids=8&confirmed=1');
    assert.equal(never.status, 303);
    assert.match(never.headers.location, /^\/mfa\?next=/);
    assert.deepEqual(done, []);
  });

  test('confirmed with a code from the last 15 minutes: deleted', async () => {
    done.length = 0;
    await post('admin', 'action=delete&ids=8&confirmed=1', 14).expect(303);
    assert.deepEqual(done, ['delete:8']);
  });

  test('the confirmation page reads the choice as the POST does', async () => {
    const ok = await r.get('/admin/inquiries/bulk/confirm?action=delete&ids=3&ids=4&back=%2Fadmin%2Finquiries%3Fshow%3Dspam').set('X-Test-Role', 'admin').expect(200);
    assert.deepEqual(ok.body, { ids: ['3', '4'], action: 'delete', back: '/admin/inquiries?show=spam', title: 'Delete 2 messages for good?' });
    await r.get('/admin/inquiries/bulk/confirm?action=delete&ids=3').set('X-Test-Role', 'editor').expect(403);
    await r.get('/admin/inquiries/bulk/confirm?action=delete').set('X-Test-Role', 'admin').expect(422);
    await r.get('/admin/inquiries/bulk/confirm?action=drop&ids=3').set('X-Test-Role', 'admin').expect(422);
  });
});

// What the Select more bar is given to draw: the on and off links keep the list's
// filters, and only the actions this person may use are offered.
describe('the bar’s locals', () => {
  const req = (role, url) => ({ user: u(role), originalUrl: url });

  test('the toggle keeps the list’s filters; ?select=1 turns selection on', () => {
    const off = bulkBarLocals(req('admin', '/admin/inquiries?show=new&kind=funder'), 'messages', { post: '/admin/inquiries/bulk' });
    assert.equal(off.selecting, false);
    assert.equal(off.onHref, '/admin/inquiries?show=new&kind=funder&select=1');
    assert.equal(off.offHref, '/admin/inquiries?show=new&kind=funder');
    assert.equal(off.back, '/admin/inquiries?show=new&kind=funder');
    const on = bulkBarLocals(req('admin', '/admin/inquiries?select=1&show=spam'), 'messages', { post: '/admin/inquiries/bulk' });
    assert.equal(on.selecting, true);
    assert.equal(on.offHref, '/admin/inquiries?show=spam');
  });

  test('only the actions this person may use, in the order asked; Move as its own control', () => {
    const admin = bulkBarLocals(req('admin', '/admin/inquiries'), 'messages', { post: '/x', actions: ['move', 'archive', 'delete'] });
    assert.deepEqual(admin.actions.map((a) => a.value), ['archive', 'delete']);
    assert.deepEqual(admin.move.options.map((o) => o.label), ['New', 'Replied', 'Spam']);
    assert.equal(admin.actions.find((a) => a.value === 'delete').confirm, null, 'a delete with a confirmation page needs no dialog');
    assert.match(admin.actions.find((a) => a.value === 'archive').confirm, /\{count\}/);
    // R23: the Website editor has no crm.edit, so nothing is offered (before R23 an editor
    // got Archive without Delete; no role holds crm.edit without data.manage now).
    const editor = bulkBarLocals(req('editor', '/admin/inquiries'), 'messages', { post: '/x', actions: ['move', 'archive', 'delete'] });
    assert.equal(editor.usable, false, 'a Website editor is offered nothing');
    const viewer = bulkBarLocals(req('viewer', '/admin/inquiries'), 'messages', { post: '/x' });
    assert.equal(viewer.usable, false, 'nothing to offer: no Select more at all');
    assert.throws(() => bulkBarLocals(req('admin', '/admin/inquiries'), 'messages', { post: '/x', actions: ['nuke'] }), /Unknown bulk action/);
  });
});
