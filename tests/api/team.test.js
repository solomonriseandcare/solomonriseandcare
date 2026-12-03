// Admin → Team → People (brief §2.6, §9.11): who may open it (§4), the list (name,
// role, projects, last active), the person panel, Invite someone (Field staff, Admin,
// Website editor; View only is no longer offered, R23), Change role, Edit details, the
// MFA re-check before invites, role changes and MFA resets (§15), the invite email and
// its link (§13), "Sign out all devices" for a lost phone (§10.10), and an audit row
// for every change (§15). Everyone signs in through the real pages, MFA included. Your
// account moved to Settings (settings-account.test.js); Field app help has
// field-help.test.js.
//
// Set-up: one app and database for the file. Unlike most admin tests, accounts here
// are made with createUser and signed in with signIn (GET /login, POST /login, /mfa
// with a fresh TOTP code), because Team changes depend on the session's real MFA time
// and on sessions being ended. Each "person" is a supertest agent that keeps its
// cookies. Email uses a stand-in SES client (below), so the invite link can be read
// back and opened. Groups: who can open Team; inviting; Change role; Edit details;
// lost phone, deactivate and MFA reset.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom, freshTotp } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const email = await import('../../src/services/email.js');

// Invite emails go to a stand-in SES client so the test can read the link they carry.
// Addresses are on SRCA's own domain: nothing is sent, and if it ever were, it would
// stay in-house (reserved example domains are deliberately never handed to SES).
const sent = [];
before(() =>
  email.setEmailTransportForTests({
    mode: 'ses',
    sesClient: {
      async send(cmd) {
        sent.push(cmd.input);
        return { MessageId: `test-${sent.length}` };
      },
    },
  }),
);
after(() => email.setEmailTransportForTests());

// Unique addresses per run on SRCA's own domain (see above).
let seq = 0;
const newAddress = () => `team-test-${process.pid}-${++seq}@solomonriseandcare.org`;

/** The /invite/<token> link in the last email sent to `to`. */
function lastInviteLink(to) {
  const msg = sent.findLast((m) => m.Destination.ToAddresses[0] === to);
  assert.ok(msg, `an email was sent to ${to}`);
  const m = /\/invite\/([A-Za-z0-9_-]{40,64})/.exec(msg.Content.Simple.Body.Text.Data);
  assert.ok(m, 'the email carries an invite link');
  return `/invite/${m[1]}`;
}

/** Make the agent's last MFA check older than 15 minutes, as if time had passed. */
// Sets mfaAt to 0 in the session row, so the next sensitive action asks for a new
// code, as it would 15 minutes after sign-in.
async function staleMfa(userId) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', '0')::json where sess ->> 'userId' = ?`, [String(userId)]);
}

/** A signed-in agent for a new account. */
async function person(roles, opts = {}) {
  const user = await createUser({ roles, ...opts });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}

/** GET a confirmation page and submit its form (action and hidden fields), as a person would. */
// Most Team actions are a GET confirmation page followed by a POST of its form; this
// follows the form exactly as a browser would, CSRF token included.
async function confirm(a, path) {
  const page = await a.get(path).expect(200);
  const form = /<section class="confirm-page"[\s\S]*?<form method="post" action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/.exec(page.text);
  assert.ok(form, 'a confirmation page with a form');
  const fields = Object.fromEntries([...form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  assert.ok(fields._csrf, 'the form carries the CSRF token');
  return a.post(form[1]).type('form').send(fields);
}

async function auditRows(action, entityId) {
  return db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');
}

// The admin who performs most of the changes below, signed in once for the file.
const admin = await person(['admin']);

// Team is admin-only (§4). Visitors go to sign-in; editors, viewers and field
// accounts get 403 on the list, the panel and every change.
describe('who can open Team', () => {
  test('anonymous visitors are sent to sign in', async () => {
    const res = await request.get('/admin/team').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin%2Fteam');
  });

  for (const roles of [['editor'], ['viewer']]) {
    test(`${roles} gets 403 on the list and on every change`, async () => {
      const { a } = await person(roles);
      await a.get('/admin/team').expect(403);
      await a.get('/admin/team/help').expect(403);
      await a.get(`/admin/team/${admin.user.id}/panel`).expect(403);
      const page = await a.get('/admin/settings').expect(200);
      const res = await a.post(`/admin/team/${admin.user.id}/disable`).type('form').send({ _csrf: csrfFrom(page.text) });
      assert.equal(res.status, 403);
      assert.equal((await db('users').where({ id: admin.user.id }).first()).status, 'active');
    });
  }

  test('a field-only account cannot open Team or Settings (§21.1 4)', async () => {
    const { a } = await person(['field']);
    await a.get('/admin/team').expect(403);
    await a.get('/admin/settings').expect(403);
  });

  test('admins see everyone: name, role (in the Team’s words), projects and last active', async () => {
    const other = await createUser({ roles: ['viewer', 'field'], displayName: 'Mele Viewer', mfa: false });
    const editor = await createUser({ roles: ['editor'], displayName: 'Eli Editor' });
    const worker = await createUser({ roles: ['field'], displayName: 'John Kiko', mfa: false });
    const project = await db('projects').orderBy('id').first('id', 'name');
    if (project) await db('project_assignments').insert({ project_id: project.id, user_id: worker.id }).onConflict().ignore();
    await db('users').where({ id: worker.id }).update({ last_seen_at: db.fn.now(), last_seen_app: 'field' });
    const res = await admin.a.get('/admin/team').expect(200);
    const row = (id) => new RegExp(`<tr data-person-id="${id}"[\\s\\S]*?</tr>`).exec(res.text)?.[0] ?? '';
    assert.match(row(other.id), /Mele Viewer/);
    assert.match(row(other.id), /View only \+ Rise On The Go/);
    assert.match(row(other.id), /<td data-label="Projects">All<\/td>/);
    assert.match(row(editor.id), /Website editor/);
    assert.match(row(worker.id), /Field staff/);
    assert.match(row(worker.id), new RegExp(`<td data-label="Projects">${project ? 1 : 'None'}</td>`));
    // One 12-hour clock across the admin (FA-9).
    assert.match(row(worker.id), /Now|Today, \d{1,2}:\d{2}\s[AP]M/);
    // R25: a row opens the person in the centred dialog, from the panel address.
    assert.match(row(other.id), new RegExp(`href="/admin/team\\?person=${other.id}#person" data-dialog-link="person-dialog" data-dialog-src="/admin/team/${other.id}/panel"`));
    assert.match(res.text, /<dialog class="detail-dialog detail-dialog--card" id="person-dialog" aria-labelledby="person-dialog-label" data-detail-dialog data-param="person" data-src-template="\/admin\/team\/\{id\}\/panel" data-list-href="\/admin\/team">/);
    assert.match(res.text, /id="person" data-panel data-dialog-panel="person-dialog"/);
    assert.match(res.text, /<script type="module" src="\/js\/admin\/detail-dialog\.js\?v=[0-9a-f]+"><\/script>/);
    assert.doesNotMatch(res.text, /split-panel\.js|data-panel-link/);
    assert.match(res.text, /id="invite"[\s\S]*?Invite someone/);
    for (const label of ['Field staff', 'Admin', 'Website editor']) assert.match(res.text, new RegExp(`name="role" value="[a-z]+"[^>]*>\\s*${label}`));
    assert.doesNotMatch(res.text, /name="role" value="viewer"/, 'View only is not offered when inviting (R23)');
    assert.match(res.text, /<strong>Website editor:<\/strong> Edits and publishes the website\. Can’t open the other parts of the admin\./);
    assert.match(res.text, /class="tabs__tab" href="\/admin\/team" aria-current="page">People</);
    assert.match(res.text, /href="\/admin\/team\/help">Field app help/);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });

  test('a person’s panel: email, phone, role, projects, last activity, sign-in set-up, entries sent', async () => {
    const worker = await createUser({ roles: ['field'], displayName: 'Mary Tega', mfa: false });
    await db('users').where({ id: worker.id }).update({ phone: '+677 745 1123', last_seen_at: db.fn.now(), last_seen_app: 'field' });
    const res = await admin.a.get(`/admin/team?person=${worker.id}`).expect(200);
    // Without JavaScript the person is drawn in the panel under the list; the dialog
    // script moves that into the dialog (R25).
    const panel = /<section class="detail-panel team-panel" id="person" data-panel data-dialog-panel="person-dialog"[\s\S]*?<\/section>/.exec(res.text)[0];
    assert.match(panel, /<h2 id="person-title"[^>]*>Mary Tega</);
    assert.match(panel, new RegExp(`mailto:${worker.email}`));
    assert.match(panel, /href="tel:\+6777451123">\+677 745 1123</);
    assert.match(panel, /Field staff/);
    assert.match(panel, /Not needed \(field staff\)/);
    assert.match(panel, /\(Rise On The Go\)/);
    assert.match(panel, /Entries sent<\/dt><dd>None yet/);
    assert.match(panel, new RegExp(`href="/admin/team/${worker.id}/roles">Change role`));
    assert.match(panel, new RegExp(`href="/admin/team/${worker.id}/new-link">Send new invite`));
    assert.match(panel, new RegExp(`href="/admin/team/${worker.id}/disable">Deactivate`));
    assert.match(res.text, new RegExp(`data-person-id="${worker.id}" class="table__row-link is-selected"`));

    const frag = await admin.a.get(`/admin/team/${worker.id}/panel`).expect(200);
    assert.doesNotMatch(frag.text, /<html/);
    assert.match(frag.text, /id="person-title"/);
    assert.match(frag.headers['cache-control'], /no-store/);
    await admin.a.get('/admin/team/99999999/panel').expect(404);
    const missing = await admin.a.get('/admin/team?person=99999999').expect(200);
    assert.match(missing.text, /That person was not found\./);

    // Your own panel has no buttons, only the way to Settings.
    const own = await admin.a.get(`/admin/team?person=${admin.user.id}`).expect(200);
    assert.match(own.text, /This is you\. Change your details in <a href="\/admin\/settings">/);
    assert.doesNotMatch(own.text, new RegExp(`/admin/team/${admin.user.id}/(disable|sign-out|reset-mfa|roles)`));
  });
});

// An invite creates the user as 'invited', an invites row with a 7-day expiry and
// its roles, emails a one-time link, and is audited. Re-sending replaces the link
// (the old one answers 410); withdrawing ends it.
describe('inviting', () => {
  test('sends the staff invite with a working 7-day link, and audits it', async () => {
    const to = newAddress();
    const form = await admin.a.get('/admin/team').expect(200);
    const res = await admin.a
      .post('/admin/team/invite')
      .type('form')
      .send(`_csrf=${encodeURIComponent(csrfFrom(form.text))}&email=${encodeURIComponent(to.toUpperCase())}&role=editor`)
      .expect(303);
    const user = await db('users').where({ email: to }).first();
    assert.equal(res.headers.location, `/admin/team?person=${user.id}#person`);
    assert.equal(user.status, 'invited');
    const invite = await db('invites').where({ email: to }).first();
    const days = (invite.expires_at - invite.created_at) / 86_400_000;
    assert.ok(Math.abs(days - 7) < 0.01, `link lasts 7 days (got ${days})`);
    const roles = await db('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', invite.id).pluck('r.key');
    assert.deepEqual(roles.sort(), ['editor']);

    const log = await db('email_log').where({ related_type: 'invite', related_id: String(invite.id) }).first();
    assert.deepEqual([log.template_key, log.status, log.to_email], ['staff_invite', 'sent', to]);
    const msg = sent.at(-1);
    assert.match(msg.Content.Simple.Body.Text.Data, /as: Website editor/);
    assert.match(msg.Content.Simple.Body.Text.Data, new RegExp(admin.user.displayName));

    // The link in the email is one the sign-up page accepts.
    await request.get(lastInviteLink(to)).expect(200);
    assert.equal((await auditRows('user.invite', user.id)).length, 1);

    const list = await admin.a.get(`/admin/team?person=${user.id}`).expect(200);
    assert.match(list.text, new RegExp(`Email sent to ${to}`), 'flash says what happened');
    assert.match(list.text, /Invited as Website editor · link works until/);
    const [row] = await auditRows('user.invite', user.id);
    assert.deepEqual(row.after.roles, ['editor']);
  });

  test('explains problems in plain words and keeps what was typed', async () => {
    const form = await admin.a.get('/admin/team').expect(200);
    const csrf = csrfFrom(form.text);
    const noRole = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: 'someone@solomonriseandcare.org' }).expect(422);
    assert.match(noRole.text, /Choose what they will be\./);
    assert.match(noRole.text, /value="someone@solomonriseandcare.org"/);
    const badEmail = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: 'not an email', role: 'editor' }).expect(422);
    assert.match(badEmail.text, /Enter a full email address/);
    for (const role of ['owner', 'viewer']) {
      const badRole = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: newAddress(), role }).expect(422);
      assert.match(badRole.text, /Choose what they will be\./, `${role} is not offered`);
    }
    const existing = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: admin.user.email, role: 'editor' }).expect(422);
    assert.match(existing.text, /already has an account/);
    // The old invite page answers 301 to the card.
    const old = await admin.a.get('/admin/team/invite').expect(301);
    assert.equal(old.headers.location, '/admin/team#invite');
  });

  test('needs a recent MFA check (§15)', async () => {
    const { user, a } = await person(['admin']);
    const page = await a.get('/admin/team').expect(200);
    await staleMfa(user.id);
    const to = newAddress();
    const res = await a.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(page.text), email: to, role: 'field' }).expect(303);
    assert.match(res.headers.location, /^\/mfa\?next=/);
    assert.equal(await db('users').where({ email: to }).first(), undefined, 'nobody was invited');
  });

  test('sending again replaces the link; withdrawing ends it', async () => {
    const to = newAddress();
    const form = await admin.a.get('/admin/team').expect(200);
    await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(form.text), email: to, role: 'editor' }).expect(303);
    const first = lastInviteLink(to);
    const { id } = await db('users').where({ email: to }).first('id');
    // Sent a while ago: within a minute the same invite again counts as a double-click
    // and changes nothing (tests/api/sweep-final-robust.test.js).
    await db('invites').where({ email: to }).update({ created_at: db.raw("now() - interval '10 minutes'") });

    const again = await confirm(admin.a, `/admin/team/${id}/resend`);
    assert.equal(again.status, 303);
    const second = lastInviteLink(to);
    assert.notEqual(first, second);
    await request.get(first).expect(410);
    await request.get(second).expect(200);

    const withdrawn = await confirm(admin.a, `/admin/team/${id}/withdraw`);
    assert.equal(withdrawn.status, 303);
    await request.get(second).expect(410);
    assert.equal((await auditRows('user.invite_withdraw', id)).length, 1);
    const list = await admin.a.get(`/admin/team?person=${id}`).expect(200);
    assert.match(list.text, /Link expired or withdrawn/);
  });
});

// Role changes are audited one row per role granted or revoked, need a recent MFA
// check, take effect on the person's next request, and can never remove your own
// Admin role (so an organisation cannot lock itself out).
describe('Change role', () => {
  test('field staff, admin, Website editor; Website editor may also work in the field app; one audit row per role', async () => {
    const target = await createUser({ roles: ['field'] });
    const page = await admin.a.get(`/admin/team/${target.id}/roles`).expect(200);
    assert.match(page.text, /name="role" value="field"[^>]*checked/);
    assert.doesNotMatch(page.text, /name="role" value="viewer"/, 'View only only for someone who has it (R23)');
    await admin.a.post(`/admin/team/${target.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'editor', alsoField: '1' }).expect(303).expect('Location', `/admin/team?person=${target.id}#person`);
    const now = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(now.sort(), ['editor', 'field']);
    assert.equal((await auditRows('user.role_grant', target.id)).length, 1);
    const again = await admin.a.get(`/admin/team/${target.id}/roles`).expect(200);
    assert.match(again.text, /name="role" value="editor"[^>]*checked/);
    assert.match(again.text, /name="alsoField" value="1"[^>]*checked/);
    await admin.a.post(`/admin/team/${target.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'admin' }).expect(303);
    const after = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(after, ['admin']);
    const revoke = await auditRows('user.role_revoke', target.id);
    assert.equal(revoke.length, 2);
    assert.equal(revoke[0].actor_user_id, admin.user.id);
  });

  test('a View only account keeps View only on offer (left as it is); a role not offered is refused', async () => {
    const target = await createUser({ roles: ['viewer'] });
    const page = await admin.a.get(`/admin/team/${target.id}/roles`).expect(200);
    assert.match(page.text, /name="role" value="viewer"[^>]*checked/);
    await admin.a.post(`/admin/team/${target.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'viewer', alsoField: '1' }).expect(303);
    const now = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(now.sort(), ['field', 'viewer']);
    const other = await createUser({ roles: ['editor'] });
    await admin.a.post(`/admin/team/${other.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'viewer' }).expect(422);
  });

  test('someone invited gets the invite again with the new role', async () => {
    const to = newAddress();
    const form = await admin.a.get('/admin/team').expect(200);
    await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(form.text), email: to, role: 'field' }).expect(303);
    const { id } = await db('users').where({ email: to }).first('id');
    const first = lastInviteLink(to);
    const page = await admin.a.get(`/admin/team/${id}/roles`).expect(200);
    assert.match(page.text, /saving sends them the invite again/);
    await admin.a.post(`/admin/team/${id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'admin' }).expect(303);
    assert.notEqual(lastInviteLink(to), first);
    const invite = await db('invites').where({ email: to }).orderBy('id', 'desc').first('id');
    const roles = await db('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', invite.id).pluck('r.key');
    assert.deepEqual(roles, ['admin']);
  });

  test('an invited View only account keeps View only on offer, and saving it as it is works', async () => {
    const users = await import('../../src/services/users.js');
    const to = newAddress();
    const { userId } = await users.createInvite({ email: to, roles: ['viewer'], invitedBy: admin.user.id }, null);
    const page = await admin.a.get(`/admin/team/${userId}/roles`).expect(200);
    assert.match(page.text, /name="role" value="viewer"[^>]*checked/);
    await admin.a.post(`/admin/team/${userId}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'viewer', alsoField: '1' }).expect(303);
    const invite = await db('invites').where({ email: to }).orderBy('id', 'desc').first('id');
    const roles = await db('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', invite.id).pluck('r.key');
    assert.deepEqual(roles.sort(), ['field', 'viewer']);
    // Someone who never held it is not offered it, even when a refused form asks for it.
    const editor = await createUser({ roles: ['editor'] });
    const refused = await admin.a.post(`/admin/team/${editor.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'viewer' }).expect(422);
    assert.doesNotMatch(refused.text, /name="role" value="viewer"/);
  });

  test('a change takes effect on the person’s next click', async () => {
    const { user, a } = await person(['editor']);
    await a.get('/admin/settings').expect(200);
    const page = await admin.a.get(`/admin/team/${user.id}/roles`).expect(200);
    await admin.a.post(`/admin/team/${user.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'field' }).expect(303);
    await a.get('/admin/settings').expect(403);
  });

  test('needs a recent MFA check (§15)', async () => {
    const { user, a } = await person(['admin']);
    const target = await createUser({ roles: ['viewer'] });
    const page = await a.get(`/admin/team/${target.id}/roles`).expect(200);
    await staleMfa(user.id);
    const res = await a.post(`/admin/team/${target.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'admin' }).expect(303);
    assert.match(res.headers.location, /^\/mfa\?next=/);
    const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(roles, ['viewer'], 'nothing changed');
  });

  test('an admin cannot remove their own admin role', async () => {
    const page = await admin.a.get(`/admin/team/${admin.user.id}/roles`).expect(200);
    const res = await admin.a.post(`/admin/team/${admin.user.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), role: 'editor' }).expect(422);
    assert.match(res.text, /can&#39;t remove your own Admin role/);
    const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', admin.user.id).pluck('r.key');
    assert.deepEqual(roles, ['admin']);
  });
});

// Email changes are audited with before and after; the phone number is personal
// data, so it is never written to the audit log.
describe('Edit details', () => {
  test('name, email and phone; the email change is audited with before and after, the phone never', async () => {
    const target = await createUser({ roles: ['field'], displayName: 'Peter Sale' });
    const page = await admin.a.get(`/admin/team/${target.id}/details`).expect(200);
    const to = newAddress();
    await admin.a.post(`/admin/team/${target.id}/details`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Peter Sale Jr', email: to, phone: '+677 123 4567' }).expect(303).expect('Location', `/admin/team?person=${target.id}#person`);
    const row = await db('users').where({ id: target.id }).first();
    assert.deepEqual([row.display_name, row.email, row.phone], ['Peter Sale Jr', to, '+677 123 4567']);
    const [a] = await auditRows('user.update', target.id);
    assert.deepEqual(a.before, { displayName: 'Peter Sale', email: target.email });
    assert.equal(a.after.email, to);
    assert.deepEqual(a.after.changed.sort(), ['display_name', 'email', 'phone']);
    assert.ok(!JSON.stringify(a).includes('123 4567'), 'the phone number is not in the log');

    const taken = await admin.a.post(`/admin/team/${target.id}/details`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Peter', email: admin.user.email, phone: '' }).expect(409);
    assert.match(taken.text, /Someone else already signs in with that email address\./);
    const badPhone = await admin.a.post(`/admin/team/${target.id}/details`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Peter', email: to, phone: 'call me' }).expect(422);
    assert.match(badPhone.text, /Use digits, spaces and \+ \( \) - only/);
    // Your own details are in Settings.
    const own = await admin.a.get(`/admin/team/${admin.user.id}/details`).expect(303);
    assert.equal(own.headers.location, '/admin/settings');
  });

  test('changing the email stops a sign-up link still open for the old address (no second account there)', async () => {
    const users = await import('../../src/services/users.js');
    const old = newAddress();
    const target = await createUser({ roles: ['admin'], email: old, displayName: 'Mary Tega' });
    await confirm(admin.a, `/admin/team/${target.id}/new-link`);
    const token = lastInviteLink(old).split('/').at(-1);
    const page = await admin.a.get(`/admin/team/${target.id}/details`).expect(200);
    const to = newAddress();
    await admin.a.post(`/admin/team/${target.id}/details`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Mary Tega', email: to, phone: '' }).expect(303);
    await assert.rejects(users.acceptInvite(token, { displayName: 'Someone at the old address', password: 'a long enough passphrase for the test' }, null), (err) => err.status === 410);
    assert.equal(await db('users').where({ email: old }).first('id'), undefined, 'no account was made at the old address');
    const [withdrawn] = await auditRows('user.invite_withdraw', target.id);
    assert.equal(withdrawn.reason, 'Their email address was changed');
  });
});

// The controls for a lost phone or a departing person. Each ends sessions or stops
// sign-in at once, stops any open sign-up link, and is audited. Actions that widen
// or restore access need a recent MFA check; "Sign out all devices" only reduces
// access, so it does not.
describe('lost phone, disable, reset MFA', () => {
  test('Sign out all devices ends every session of that person; their next request is signed out (§10.10)', async () => {
    const { user, a } = await person(['field']);
    const phone2 = agent();
    await signIn(phone2, user);
    assert.ok((await a.get('/api/auth/session').expect(200)).body.user);

    const res = await confirm(admin.a, `/admin/team/${user.id}/sign-out`);
    assert.equal(res.status, 303);
    for (const device of [a, phone2]) assert.equal((await device.get('/api/auth/session').expect(200)).body.user, null);
    const [row] = await auditRows('user.sign_out_everywhere', user.id);
    assert.equal(row.after.sessionsEnded, 2);
    assert.equal(row.actor_user_id, admin.user.id);
  });

  test('Sign out all devices says how each kind of account comes back', async () => {
    const lines = async (id) => {
      const res = await admin.a.get(`/admin/team/${id}/sign-out`).expect(200);
      return [...res.text.matchAll(/<p>([^<]+)<\/p>/g)].map((m) => m[1]).join(' ');
    };
    // A field account without a code app (require_mfa_for_field is off): the password alone.
    const { user: noCode } = await person(['field'], { mfa: false });
    const plain = await lines(noCode.id);
    assert.match(plain, /Posts saved on a field phone but not yet sent stay on that phone/);
    assert.match(plain, /signing in again on that phone with their password alone/);
    assert.doesNotMatch(plain, /and a sign-in code/);
    // A field account that set up a code app keeps being asked for it.
    const { user: withCode } = await person(['field']);
    assert.match(await lines(withCode.id), /after signing in again with their password and a sign-in code\./);
    // Staff who can't use the field app have no posts on a phone.
    const { user: editor } = await person(['editor']);
    const staff = await lines(editor.id);
    assert.doesNotMatch(staff, /field phone|send posts/);
    assert.match(staff, /They can come back by signing in again with their password and a sign-in code\./);
  });

  test('Deactivate signs them out and stops sign-in; Reactivate lets them back', async () => {
    const { user, a } = await person(['editor']);
    await confirm(admin.a, `/admin/team/${user.id}/disable`);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'disabled');
    assert.equal((await a.get('/api/auth/session').expect(200)).body.user, null);
    assert.equal((await auditRows('user.disable', user.id)).length, 1);

    const list = await admin.a.get(`/admin/team?person=${user.id}`).expect(200);
    assert.match(list.text, new RegExp(`/admin/team/${user.id}/enable">Reactivate`));
    assert.match(list.text, new RegExp(`data-person-id="${user.id}" class="table__row-link is-muted`));
    await confirm(admin.a, `/admin/team/${user.id}/enable`);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'active');
    assert.equal((await auditRows('user.enable', user.id)).length, 1);
    await signIn(agent(), user);
  });

  // BB-5: the same status change in Data → Tables → Staff accounts needs a recent code.
  test('Deactivate and Reactivate need a recent MFA check; Sign out everywhere does not', async () => {
    const { user, a } = await person(['admin']);
    const { user: target } = await person(['editor']);
    await a.get('/admin/team').expect(200);
    await staleMfa(user.id);
    for (const name of ['disable', 'enable']) {
      const res = await a.get(`/admin/team/${target.id}/${name}`).expect(303);
      assert.equal(res.headers.location, `/mfa?next=${encodeURIComponent(`/admin/team/${target.id}/${name}`)}`);
    }
    const page = await a.get('/admin/settings').expect(200);
    const post = await a.post(`/admin/team/${target.id}/disable`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    assert.match(post.headers.location, /^\/mfa\?next=/);
    assert.equal((await db('users').where({ id: target.id }).first()).status, 'active', 'not deactivated');
    assert.equal((await a.get(`/admin/team/${target.id}/sign-out`)).status, 200, 'sign out only reduces access');
  });

  test('Reset MFA needs a recent check, then forgets the app and the codes', async () => {
    const { user } = await person(['viewer']);
    await staleMfa(admin.user.id);
    const res = await admin.a.get(`/admin/team/${user.id}/reset-mfa`).expect(303);
    assert.equal(res.headers.location, `/mfa?next=${encodeURIComponent(`/admin/team/${user.id}/reset-mfa`)}`);
    const mfa = await admin.a.get('/mfa').expect(200);
    await admin.a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code: await freshTotp(admin.user.mfaSecret) }).expect(303);

    await confirm(admin.a, `/admin/team/${user.id}/reset-mfa`);
    const row = await db('users').where({ id: user.id }).first();
    assert.equal(row.mfa_enabled, false);
    assert.equal(row.mfa_secret_enc, null);
    assert.equal((await auditRows('mfa.reset', user.id)).length, 1);
  });

  test('a new sign-up link lets someone who forgot their password back in', async () => {
    const { user } = await person(['editor'], { email: newAddress() });
    await confirm(admin.a, `/admin/team/${user.id}/new-link`);
    const link = lastInviteLink(user.email);
    await request.get(link).expect(200);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'active', 'still active until they use it');
  });

  test('a deactivated account is not offered a new invite: only Reactivate turns it back on', async () => {
    const { user } = await person(['editor'], { email: newAddress() });
    await confirm(admin.a, `/admin/team/${user.id}/disable`);
    const list = await admin.a.get(`/admin/team?person=${user.id}`).expect(200);
    assert.doesNotMatch(list.text, new RegExp(`/admin/team/${user.id}/new-link`));
    assert.equal((await admin.a.get(`/admin/team/${user.id}/new-link`).expect(303)).headers.location, `/admin/team?person=${user.id}#person`);

    const page = await admin.a.get('/admin/settings').expect(200);
    await admin.a.post(`/admin/team/${user.id}/new-link`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    assert.equal(await db('invites').where({ email: user.email }).first(), undefined, 'no link was made');
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'disabled');
  });

  test('disabling someone stops a sign-up link they were already sent', async () => {
    const { user } = await person(['editor'], { email: newAddress() });
    await confirm(admin.a, `/admin/team/${user.id}/new-link`);
    const link = lastInviteLink(user.email);
    await request.get(link).expect(200);

    await confirm(admin.a, `/admin/team/${user.id}/disable`);
    const after = await request.get(link);
    assert.notEqual(after.status, 200, 'the link no longer opens the sign-up form');
    assert.equal((await auditRows('user.invite_withdraw', user.id)).length, 1);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'disabled');
  });

  test('the Team screen never acts on your own account', async () => {
    const page = await admin.a.get('/admin/settings').expect(200);
    const res = await admin.a.post(`/admin/team/${admin.user.id}/disable`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    assert.equal(res.headers.location, '/admin/team');
    assert.equal((await db('users').where({ id: admin.user.id }).first()).status, 'active');
    const list = await admin.a.get('/admin/team').expect(200);
    assert.match(list.text, /use Settings → Your account instead/);
  });

  test('changes without the CSRF token are refused (§15)', async () => {
    const target = await createUser({ roles: ['viewer'] });
    const res = await admin.a.post(`/admin/team/${target.id}/disable`).type('form').send({});
    assert.equal(res.status, 403);
    assert.equal((await db('users').where({ id: target.id }).first()).status, 'active');
  });

  test('unknown people are a 404', async () => {
    await admin.a.get('/admin/team/999999/sign-out').expect(404);
    await admin.a.get('/admin/team/abc/roles').expect(404);
  });
});
