// Admin → Team (§9.11) and Your account (§9.1): who may open them (§4), the MFA
// re-check before invites, role changes and MFA resets (§15), the invite email and its
// link (§13), "Sign out all devices" for a lost phone (§10.10), and an audit row for
// every change (§15). Everyone signs in through the real pages, MFA included.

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
async function confirm(a, path) {
  const page = await a.get(path).expect(200);
  const form = /<section class="confirm-page"[\s\S]*?<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/.exec(page.text);
  assert.ok(form, 'a confirmation page with a form');
  const fields = Object.fromEntries([...form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  assert.ok(fields._csrf, 'the form carries the CSRF token');
  return a.post(form[1]).type('form').send(fields);
}

async function auditRows(action, entityId) {
  return db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');
}

const admin = await person(['admin']);

describe('who can open Team', () => {
  test('anonymous visitors are sent to sign in', async () => {
    const res = await request.get('/admin/team').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin%2Fteam');
  });

  for (const roles of [['editor'], ['viewer']]) {
    test(`${roles} gets 403 on the list and on every change`, async () => {
      const { a } = await person(roles);
      await a.get('/admin/team').expect(403);
      await a.get('/admin/team/invite').expect(403);
      const page = await a.get('/admin/account').expect(200);
      const res = await a.post(`/admin/team/${admin.user.id}/disable`).type('form').send({ _csrf: csrfFrom(page.text) });
      assert.equal(res.status, 403);
      assert.equal((await db('users').where({ id: admin.user.id }).first()).status, 'active');
    });
  }

  test('a field-only account cannot open Team or Your account (§21.1 4)', async () => {
    const { a } = await person(['field']);
    await a.get('/admin/team').expect(403);
    await a.get('/admin/account').expect(403);
  });

  test('admins see everyone with roles, status, last sign-in and MFA', async () => {
    const other = await createUser({ roles: ['editor', 'field'], displayName: 'Mele Editor', mfa: false });
    const res = await admin.a.get('/admin/team').expect(200);
    assert.match(res.text, /Mele Editor/);
    assert.match(res.text, /Editor and Field staff/);
    assert.match(res.text, /Not set up yet/);
    assert.match(res.text, new RegExp(`/admin/team/${other.id}/roles`));
    assert.match(res.text, new RegExp(`/admin/team/${other.id}/sign-out`));
    // The signed-in admin's own row links to Your account, not to actions on itself.
    assert.doesNotMatch(res.text, new RegExp(`/admin/team/${admin.user.id}/(disable|sign-out|reset-mfa)`));
    // DECISIONS §62: no tip banner; the screen's guide topic is one click away.
    assert.doesNotMatch(res.text, /class="admin-tip"/);
    assert.match(res.text, /href="\/admin\/guide#adding-a-team-member">Help with this screen</);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });
});

describe('inviting', () => {
  test('sends the staff invite with a working 7-day link, and audits it', async () => {
    const to = newAddress();
    const form = await admin.a.get('/admin/team/invite').expect(200);
    const res = await admin.a
      .post('/admin/team/invite')
      .type('form')
      .send(`_csrf=${encodeURIComponent(csrfFrom(form.text))}&email=${encodeURIComponent(to.toUpperCase())}&roles=editor&roles=field`)
      .expect(303);
    assert.equal(res.headers.location, '/admin/team');

    const user = await db('users').where({ email: to }).first();
    assert.equal(user.status, 'invited');
    const invite = await db('invites').where({ email: to }).first();
    const days = (invite.expires_at - invite.created_at) / 86_400_000;
    assert.ok(Math.abs(days - 7) < 0.01, `link lasts 7 days (got ${days})`);
    const roles = await db('invite_roles as ir').join('roles as r', 'r.id', 'ir.role_id').where('ir.invite_id', invite.id).pluck('r.key');
    assert.deepEqual(roles.sort(), ['editor', 'field']);

    const log = await db('email_log').where({ related_type: 'invite', related_id: String(invite.id) }).first();
    assert.deepEqual([log.template_key, log.status, log.to_email], ['staff_invite', 'sent', to]);
    const msg = sent.at(-1);
    assert.match(msg.Content.Simple.Body.Text.Data, /as: Editor and Field staff/);
    assert.match(msg.Content.Simple.Body.Text.Data, new RegExp(admin.user.displayName));

    // The link in the email is one the sign-up page accepts.
    await request.get(lastInviteLink(to)).expect(200);
    assert.equal((await auditRows('user.invite', user.id)).length, 1);

    const list = await admin.a.get('/admin/team').expect(200);
    assert.match(list.text, new RegExp(`Email sent to ${to}`), 'flash says what happened');
    assert.match(list.text, /Invited as Editor and Field staff/);
    assert.match(list.text, /Link works until/);
  });

  test('explains problems in plain words and keeps what was typed', async () => {
    const form = await admin.a.get('/admin/team/invite').expect(200);
    const csrf = csrfFrom(form.text);
    const noRoles = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: 'someone@solomonriseandcare.org' }).expect(422);
    assert.match(noRoles.text, /Choose at least one role\./);
    assert.match(noRoles.text, /value="someone@solomonriseandcare.org"/);
    const badEmail = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: 'not an email', roles: 'viewer' }).expect(422);
    assert.match(badEmail.text, /Enter a full email address/);
    const badRole = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: newAddress(), roles: 'owner' }).expect(422);
    assert.match(badRole.text, /Choose roles from the list/);
    const existing = await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrf, email: admin.user.email, roles: 'viewer' }).expect(422);
    assert.match(existing.text, /already has an account/);
  });

  test('needs a recent MFA check (§15), then returns to the form', async () => {
    const { user, a } = await person(['admin']);
    await staleMfa(user.id);
    const res = await a.get('/admin/team/invite').expect(303);
    assert.equal(res.headers.location, '/mfa?next=%2Fadmin%2Fteam%2Finvite');
    const mfa = await a.get('/mfa').expect(200);
    const back = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code: await freshTotp(user.mfaSecret), next: '/admin/team/invite' }).expect(303);
    assert.equal(back.headers.location, '/admin/team/invite');
    await a.get('/admin/team/invite').expect(200);
  });

  test('sending again replaces the link; withdrawing ends it', async () => {
    const to = newAddress();
    const form = await admin.a.get('/admin/team/invite').expect(200);
    await admin.a.post('/admin/team/invite').type('form').send({ _csrf: csrfFrom(form.text), email: to, roles: 'viewer' }).expect(303);
    const first = lastInviteLink(to);
    const { id } = await db('users').where({ email: to }).first('id');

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
    const list = await admin.a.get('/admin/team').expect(200);
    assert.match(list.text, /Link expired or withdrawn/);
  });
});

describe('roles', () => {
  test('grants and revokes, one audit row per role (§5.2 user.role_grant / user.role_revoke)', async () => {
    const target = await createUser({ roles: ['viewer'] });
    const page = await admin.a.get(`/admin/team/${target.id}/roles`).expect(200);
    assert.match(page.text, /name="roles" value="viewer"[^>]*checked/);
    await admin.a
      .post(`/admin/team/${target.id}/roles`)
      .type('form')
      .send(`_csrf=${encodeURIComponent(csrfFrom(page.text))}&roles=editor&roles=field`)
      .expect(303);
    const now = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(now.sort(), ['editor', 'field']);
    assert.equal((await auditRows('user.role_grant', target.id)).length, 2);
    const revoke = await auditRows('user.role_revoke', target.id);
    assert.equal(revoke.length, 1);
    assert.equal(revoke[0].actor_user_id, admin.user.id);
    assert.equal(revoke[0].after.role, 'viewer');
  });

  test('a change takes effect on the person’s next click', async () => {
    const { user, a } = await person(['editor']);
    await a.get('/admin/account').expect(200);
    const page = await admin.a.get(`/admin/team/${user.id}/roles`).expect(200);
    await admin.a.post(`/admin/team/${user.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), roles: 'field' }).expect(303);
    await a.get('/admin/account').expect(403);
  });

  test('needs a recent MFA check (§15)', async () => {
    const { user, a } = await person(['admin']);
    const target = await createUser({ roles: ['viewer'] });
    const page = await a.get(`/admin/team/${target.id}/roles`).expect(200);
    await staleMfa(user.id);
    const res = await a.post(`/admin/team/${target.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), roles: 'admin' }).expect(303);
    assert.match(res.headers.location, /^\/mfa\?next=/);
    const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', target.id).pluck('r.key');
    assert.deepEqual(roles, ['viewer'], 'nothing changed');
  });

  test('an admin cannot remove their own admin role', async () => {
    const page = await admin.a.get(`/admin/team/${admin.user.id}/roles`).expect(200);
    const res = await admin.a.post(`/admin/team/${admin.user.id}/roles`).type('form').send({ _csrf: csrfFrom(page.text), roles: 'editor' }).expect(422);
    assert.match(res.text, /can&#39;t remove your own Admin role/);
    const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', admin.user.id).pluck('r.key');
    assert.deepEqual(roles, ['admin']);
  });
});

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

  test('Disable signs them out and stops sign-in; Enable lets them back', async () => {
    const { user, a } = await person(['editor']);
    await confirm(admin.a, `/admin/team/${user.id}/disable`);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'disabled');
    assert.equal((await a.get('/api/auth/session').expect(200)).body.user, null);
    assert.equal((await auditRows('user.disable', user.id)).length, 1);

    const list = await admin.a.get('/admin/team').expect(200);
    assert.match(list.text, new RegExp(`/admin/team/${user.id}/enable`));
    await confirm(admin.a, `/admin/team/${user.id}/enable`);
    assert.equal((await db('users').where({ id: user.id }).first()).status, 'active');
    assert.equal((await auditRows('user.enable', user.id)).length, 1);
    await signIn(agent(), user);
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

  test('a disabled account is not offered a new sign-up link: only Enable turns it back on', async () => {
    const { user } = await person(['editor'], { email: newAddress() });
    await confirm(admin.a, `/admin/team/${user.id}/disable`);
    const list = await admin.a.get('/admin/team').expect(200);
    assert.doesNotMatch(list.text, new RegExp(`/admin/team/${user.id}/new-link`));
    assert.equal((await admin.a.get(`/admin/team/${user.id}/new-link`).expect(303)).headers.location, '/admin/team');

    const page = await admin.a.get('/admin/account').expect(200);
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
    const page = await admin.a.get('/admin/account').expect(200);
    const res = await admin.a.post(`/admin/team/${admin.user.id}/disable`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    assert.equal(res.headers.location, '/admin/team');
    assert.equal((await db('users').where({ id: admin.user.id }).first()).status, 'active');
    const list = await admin.a.get('/admin/team').expect(200);
    assert.match(list.text, /use Your account instead/);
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

describe('Your account', () => {
  test('shows roles, recovery codes left and devices, with sign-out controls', async () => {
    const { a } = await person(['editor', 'viewer']);
    const res = await a.get('/admin/account').expect(200);
    assert.match(res.text, /Editor, Viewer/);
    assert.match(res.text, /signed in only here/);
    assert.match(res.text, /action="\/logout"/);
    assert.match(res.text, /href="\/admin\/account\/sign-out-everywhere"/);
    assert.match(res.text, /href="\/admin\/guide#your-account">Help with this screen</);
  });

  test('Make new recovery codes: MFA re-check, 10 new codes shown once, old ones stop working', async () => {
    const { user, a } = await person(['viewer'], { mfa: false }); // enrols at sign-in, so it has codes
    assert.equal(user.recoveryCodes.length, 10);
    const oldCode = user.recoveryCodes[0];

    await staleMfa(user.id);
    await a.get('/admin/account/recovery-codes').expect(303);
    const mfa = await a.get('/mfa').expect(200);
    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code: await freshTotp(user.mfaSecret) }).expect(303);

    const done = await confirm(a, '/admin/account/recovery-codes');
    assert.equal(done.status, 200);
    assert.equal(done.headers['cache-control'], 'private, no-store');
    const codes = [...done.text.matchAll(/<li><code>([A-Z0-9-]+)<\/code><\/li>/g)].map((m) => m[1]);
    assert.equal(codes.length, 10);
    assert.ok(!codes.includes(oldCode));
    assert.equal((await auditRows('mfa.recovery_regenerate', user.id)).length, 1);

    // A new code works at sign-in and an old one does not.
    const phone = agent();
    const login = await phone.get('/login').expect(200);
    await phone.post('/login').type('form').send({ _csrf: csrfFrom(login.text), email: user.email, password: user.password }).expect(303);
    const rec = await phone.get('/mfa/recovery').expect(200);
    await phone.post('/mfa/recovery').type('form').send({ _csrf: csrfFrom(rec.text), code: oldCode }).expect(401);
    const ok = await phone.post('/mfa/recovery').type('form').send({ _csrf: csrfFrom(rec.text), code: codes[0] });
    assert.ok([200, 303].includes(ok.status), `new code accepted (got ${ok.status})`);
    assert.ok((await phone.get('/api/auth/session').expect(200)).body.user);
  });

  test('Sign out everywhere ends this and every other session', async () => {
    const { user, a } = await person(['editor']);
    const other = agent();
    await signIn(other, user);
    const res = await confirm(a, '/admin/account/sign-out-everywhere');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/login?signed_out=1');
    for (const device of [a, other]) assert.equal((await device.get('/api/auth/session').expect(200)).body.user, null);
    const left = await db('session').whereRaw(`sess ->> 'userId' = ?`, [String(user.id)]).count({ n: '*' }).first();
    assert.equal(left.n, 0);
  });
});
