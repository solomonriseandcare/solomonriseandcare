// Admin → Team (§9.11): the people who can sign in, what each may do, and the
// controls for when something goes wrong (a lost phone, a forgotten password, someone
// leaving). Admin only (§4 "Team: invite, roles, disable, reset MFA, sign out devices").
//
// The rules (last admin, invite tokens, roles granted on acceptance, ending sessions)
// and their audit rows live in services/users.js; this file is the screens around
// them, plus the invite email (services/email.js), which that service leaves to us.
//
// Every destructive action is a link to its own confirmation page rather than a button
// with a pop-up: it works without JavaScript, a mis-tap on a phone costs nothing, and
// it gives requireRecentMfa somewhere to come back to (after the MFA re-check the
// person lands on the page and confirms, not on a POST address that cannot be shown).
//
// Role changes and MFA resets re-check MFA when the last check is older than 15
// minutes (§15). Invites and new sign-up links do too: each creates a link that
// grants roles or replaces someone's password, so they are role changes in effect.

import { Router } from 'express';
import { z } from 'zod';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { ROLES } from '../../middleware/roles.js';
import { sendEmail } from '../../services/email.js';
import { getSetting } from '../../services/settings.js';
import {
  INVITE_DAYS,
  createInvite,
  getUser,
  getUserByEmail,
  listUsers,
  normalizeEmail,
  resetMfa,
  setUserRoles,
  setUserStatus,
  signOutEverywhere,
  withdrawInvite,
} from '../../services/users.js';

const router = Router();
const canManage = requireCan('team.manage');
const recentMfa = requireRecentMfa(15);

/** Display order: most powerful first, as §4 lists them. */
const ROLE_ORDER = [ROLES.ADMIN, ROLES.EDITOR, ROLES.VIEWER, ROLES.FIELD];

// What each role means, in the owner's words (§2.9), summarised from the §4 table.
const ROLE_HELP = {
  admin: 'Everything, including the team, settings, the data screen and exports.',
  editor: 'Edit and publish the website, review field entries and work in the CRM.',
  viewer: 'Look at dashboards, the CRM and field entries without changing anything.',
  field: 'Use the field app on a phone to post updates for their assigned projects.',
};

// ---------------------------------------------------------------------------------
// Helpers

async function loadRoles() {
  const rows = await db('roles').whereIn('key', ROLE_ORDER).select('key', 'label');
  return ROLE_ORDER.map((key) => rows.find((r) => r.key === key))
    .filter(Boolean)
    .map((r) => ({ ...r, help: ROLE_HELP[r.key] }));
}

/** ['field', 'editor'] → "Editor and Field staff" */
function roleNames(keys, roles) {
  const labels = ROLE_ORDER.filter((k) => keys.includes(k)).map((k) => roles.find((r) => r.key === k)?.label ?? k);
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

async function findUser(rawId) {
  const parsed = idParam.safeParse(rawId);
  const user = parsed.success ? await getUser(parsed.data) : null;
  if (!user) throw new HttpError(404, 'not_found', 'That person was not found.');
  return { ...user, name: user.displayName ?? user.email };
}

/**
 * The newest unaccepted invite for each address, with the roles it will grant. Read
 * here only for display; invites are created through services/users.js.
 * @param {string[]} emails
 * @returns {Promise<Map<string, {id: number, roles: string[], expiresAt: Date, open: boolean}>>}
 */
async function latestInvites(emails) {
  if (!emails.length) return new Map();
  const rows = await db('invites as i')
    .whereIn('i.email', emails)
    .whereNull('i.accepted_at')
    .distinctOn('i.email')
    .orderBy([{ column: 'i.email' }, { column: 'i.created_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
    .select(
      'i.id',
      'i.email',
      'i.expires_at',
      db.raw('i.expires_at > now() as open'),
      db.raw(
        `coalesce((select array_agg(r.key) from invite_roles ir join roles r on r.id = ir.role_id where ir.invite_id = i.id), '{}') as roles`,
      ),
    );
  return new Map(rows.map((r) => [normalizeEmail(r.email), { id: r.id, roles: r.roles, expiresAt: r.expires_at, open: r.open }]));
}

async function inviteFor(user) {
  if (user.status !== 'invited') return null;
  const email = normalizeEmail(user.email);
  return (await latestInvites([email])).get(email) ?? null;
}

/** Dates in the staff time zone (§9.13). */
async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone });
  return { dateTime: (d) => (d ? dateTime.format(d) : null), date: (d) => (d ? date.format(d) : null) };
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/**
 * Email the link from createInvite (§13 "staff invite") and say in plain words what
 * happened. createInvite resolves only after its transaction has committed, so nobody
 * is emailed a link that was rolled back.
 * @returns {Promise<{type: string, message: string}>}
 */
async function emailInvite(req, invite, { email, roleKeys }) {
  const [roles, fmt] = await Promise.all([loadRoles(), formatter()]);
  const result = await sendEmail({
    to: email,
    templateKey: 'staff_invite',
    data: {
      inviter: req.user.displayName || req.user.email,
      roles: roleNames(roleKeys, roles),
      link: invite.url,
      expires: fmt.date(invite.expiresAt),
    },
    related: { type: 'invite', id: invite.inviteId },
  });
  if (result.status === 'sent') return { type: 'success', message: `Email sent to ${email}.` };
  if (result.status === 'logged') {
    return {
      type: 'info',
      message: `Link created for ${email}. Email sending is not switched on here, so the message was written to the server log instead of being sent.`,
    };
  }
  return {
    type: 'error',
    message: `The link for ${email} was created, but the email could not be sent. Try sending it again in a few minutes.`,
  };
}

// ---------------------------------------------------------------------------------
// Per-person actions. Each has a confirmation page (GET) and the change (POST).
// `applies` decides both whether the list offers it and whether its address works.

const ACTIONS = {
  'sign-out': {
    mfa: false,
    applies: (u) => u.status !== 'invited',
    confirm: (u) => ({
      title: 'Sign out all devices',
      heading: `Sign ${u.name} out on all devices?`,
      lines: [
        'Use this when a phone or computer is lost or stolen. Everywhere they are signed in ends straight away, and a lost phone can no longer send posts or download anything new.',
        'Posts saved on a field phone but not yet sent stay on that phone. They can only be sent after signing in again with the password and sign-in code.',
      ],
      button: 'Sign out all devices',
      danger: true,
    }),
    async apply(req, u) {
      const ended = await signOutEverywhere(u.id, req);
      return ended ? `${u.name} has been signed out on all devices.` : `${u.name} was not signed in anywhere, so nothing needed to change.`;
    },
  },
  'reset-mfa': {
    mfa: true,
    applies: (u) => u.status === 'active' && u.mfaEnabled,
    confirm: (u) => ({
      title: 'Reset sign-in codes',
      heading: `Reset ${u.name}'s sign-in code app?`,
      lines: [
        'Use this when they have a new phone, or have lost their code app and their recovery codes.',
        `${u.name} is signed out everywhere and sets up the code app again the next time they sign in with their password. Their old recovery codes stop working.`,
      ],
      button: 'Reset sign-in codes',
      danger: true,
    }),
    async apply(req, u) {
      await resetMfa(u.id, req);
      return `${u.name}'s sign-in codes were reset. They will set up the code app again the next time they sign in.`;
    },
  },
  'new-link': {
    mfa: true,
    // There is no "forgot password" email in the spec; an admin sending a new sign-up
    // link is the way back in (services/users.js createInvite, allowExisting).
    // Active accounts only: accepting a link sets the account active, so offering it to
    // a disabled person would quietly undo the Disable. Turning an account back on stays
    // the deliberate Enable action, with its own audit row (§9.11 "Every change is audited").
    applies: (u) => u.status === 'active' && u.roles.length > 0,
    confirm: (u) => ({
      title: 'Send a new sign-up link',
      heading: `Send ${u.name} a new sign-up link?`,
      lines: [
        'Use this when they have forgotten their password, or lost their phone and their recovery codes.',
        `They get an email with a link that works for ${INVITE_DAYS} days. With it they choose a new password and set up the sign-in code app again. Until they use it, their current password keeps working.`,
      ],
      button: 'Send a new sign-up link',
      danger: false,
    }),
    async apply(req, u) {
      const invite = await createInvite({ email: u.email, roles: u.roles, invitedBy: req.user.id, allowExisting: true }, req);
      return emailInvite(req, invite, { email: u.email, roleKeys: u.roles });
    },
  },
  resend: {
    mfa: true,
    applies: (u, invite) => u.status === 'invited' && Boolean(invite?.roles.length),
    confirm: (u) => ({
      title: 'Send the invite again',
      heading: `Send the invite to ${u.email} again?`,
      lines: [`A new email goes out with a new link that works for ${INVITE_DAYS} days.`, 'The link in any earlier invite email stops working.'],
      button: 'Send the invite again',
      danger: false,
    }),
    async apply(req, u, invite) {
      const created = await createInvite({ email: u.email, roles: invite.roles, invitedBy: req.user.id }, req);
      return emailInvite(req, created, { email: u.email, roleKeys: invite.roles });
    },
  },
  withdraw: {
    mfa: false,
    applies: (u, invite) => u.status === 'invited' && Boolean(invite?.open),
    confirm: (u) => ({
      title: 'Withdraw invite',
      heading: `Withdraw the invite for ${u.email}?`,
      lines: [
        'The link in their email stops working straight away. Use this if the invite went to the wrong address.',
        'You can invite them again at any time.',
      ],
      button: 'Withdraw invite',
      danger: true,
    }),
    async apply(req, u) {
      const ended = await withdrawInvite(u.id, req);
      return ended ? `The invite for ${u.email} was withdrawn. Its link no longer works.` : `The invite for ${u.email} had already stopped working.`;
    },
  },
  disable: {
    mfa: false,
    applies: (u) => u.status === 'active',
    confirm: (u) => ({
      title: 'Disable account',
      heading: `Disable ${u.name}'s account?`,
      lines: [
        `${u.name} won't be able to sign in, and is signed out on every phone and computer straight away.`,
        'Any sign-up link they were sent stops working too.',
        'Nothing they made is deleted. You can enable the account again later.',
      ],
      button: 'Disable account',
      danger: true,
    }),
    async apply(req, u) {
      // setUserStatus also ends any open sign-up link in the same transaction: one sent
      // while they were active would otherwise, once used, turn the account back on.
      await setUserStatus(u.id, 'disabled', req);
      return `${u.name}'s account is disabled and they have been signed out everywhere.`;
    },
  },
  enable: {
    mfa: false,
    applies: (u) => u.status === 'disabled',
    confirm: (u) => ({
      title: 'Enable account',
      heading: `Enable ${u.name}'s account?`,
      lines: [`${u.name} will be able to sign in again with their password and sign-in code.`],
      button: 'Enable account',
      danger: false,
    }),
    async apply(req, u) {
      await setUserStatus(u.id, 'active', req);
      return `${u.name}'s account is enabled.`;
    },
  },
};

// ---------------------------------------------------------------------------------
// The list

router.get('/team', canManage, async (req, res) => {
  const [roles, fmt, users] = await Promise.all([loadRoles(), formatter(), listUsers()]);
  const invites = await latestInvites(users.filter((u) => u.status === 'invited').map((u) => normalizeEmail(u.email)));
  const now = Date.now();

  const rows = users.map((user) => {
    const u = { ...user, name: user.displayName ?? user.email };
    const invite = invites.get(normalizeEmail(u.email)) ?? null;
    const isSelf = u.id === req.user.id;
    let inviteNote = null;
    if (u.status === 'invited') {
      if (!invite) inviteNote = 'No invite link';
      else if (invite.open) inviteNote = `Link works until ${fmt.date(invite.expiresAt)}`;
      else inviteNote = 'Link expired or withdrawn';
    }
    let canDo = roleNames(u.roles, roles) || 'No roles yet';
    if (u.status === 'invited') canDo = invite?.roles.length ? `Invited as ${roleNames(invite.roles, roles)}` : 'No roles yet';
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      status: u.status,
      isSelf,
      canDo,
      inviteNote,
      mfaOn: u.mfaEnabled,
      lastSignIn: fmt.dateTime(u.lastLoginAt) ?? 'Never',
      lockedUntil: u.lockedUntil && u.lockedUntil.getTime() > now ? fmt.dateTime(u.lockedUntil) : null,
      canChangeRoles: u.status !== 'invited',
      actions: isSelf
        ? []
        : Object.entries(ACTIONS)
            .filter(([, a]) => a.applies(u, invite))
            .map(([name, a]) => {
              const c = a.confirm(u, invite);
              return { href: `/admin/team/${u.id}/${name}`, label: c.button, danger: c.danger };
            }),
    };
  });

  return res.renderPage('admin/team/index', { title: 'Team', users: rows }, { layout: 'admin' });
});

// ---------------------------------------------------------------------------------
// Inviting

const roleList = z.preprocess(
  (v) => (v === undefined || v === '' ? [] : [...new Set([v].flat())]),
  z.array(z.enum(ROLE_ORDER, { error: 'Choose roles from the list.' })).min(1, 'Choose at least one role.').max(ROLE_ORDER.length),
);

const inviteSchema = z.object({
  email: z
    .string({ error: 'Enter their email address.' })
    .trim()
    .toLowerCase()
    .min(1, 'Enter their email address.')
    .max(254, 'That email address is too long.')
    .pipe(z.email('Enter a full email address, like name@example.org.')),
  roles: roleList,
});

function fieldErrors(zodError) {
  const out = {};
  for (const issue of zodError.issues) out[issue.path[0]] ??= issue.message;
  return out;
}

async function renderInvite(req, res, { values = {}, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  return res.renderPage(
    'admin/team/invite',
    { title: 'Invite someone', roles: await loadRoles(), values: { email: '', roles: [], ...values }, errors, inviteDays: INVITE_DAYS },
    { layout: 'admin' },
  );
}

router.get('/team/invite', canManage, recentMfa, (req, res) => renderInvite(req, res));

router.post('/team/invite', canManage, recentMfa, async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) {
    return renderInvite(req, res, {
      values: { email: String(req.body.email ?? '').slice(0, 254), roles: [req.body.roles ?? []].flat() },
      errors: fieldErrors(parsed.error),
    });
  }
  const { email, roles } = parsed.data;

  // Someone who already has an account gets a clearer message than the service's
  // generic refusal; an address that was only invited simply gets a fresh invite
  // with the roles chosen now, which is also how an invite's roles are changed.
  const existing = await getUserByEmail(email);
  if (existing && existing.status !== 'invited') {
    return renderInvite(req, res, {
      values: { email, roles },
      errors: {
        email:
          existing.status === 'disabled'
            ? 'This person already has an account, but it is disabled. Find them in the list and choose Enable account.'
            : 'This person already has an account. Find them in the list to change what they can do.',
      },
    });
  }

  const invite = await createInvite({ email, roles, invitedBy: req.user.id }, req);
  const outcome = await emailInvite(req, invite, { email, roleKeys: roles });
  flash(req, outcome.type, outcome.message);
  return res.redirect(303, '/admin/team');
});

// ---------------------------------------------------------------------------------
// Roles

async function renderRoles(req, res, user, { selected, errors = {} }) {
  if (Object.keys(errors).length) res.status(422);
  return res.renderPage(
    'admin/team/roles',
    { title: `What ${user.name} can do`, person: user, roles: await loadRoles(), selected, errors, isSelf: user.id === req.user.id },
    { layout: 'admin' },
  );
}

/** Invited people get their roles from the invite; they are changed by inviting again. */
function rolesComeFromInvite(req, res, user) {
  if (user.status !== 'invited') return false;
  flash(req, 'info', `${user.email} has not accepted the invite yet. To change what they can do, invite them again with the new roles.`);
  res.redirect(303, '/admin/team');
  return true;
}

router.get('/team/:id/roles', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  if (rolesComeFromInvite(req, res, user)) return;
  return renderRoles(req, res, user, { selected: user.roles });
});

router.post('/team/:id/roles', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  if (rolesComeFromInvite(req, res, user)) return;
  const parsed = z.object({ roles: roleList }).safeParse(req.body);
  if (!parsed.success) {
    return renderRoles(req, res, user, {
      selected: [req.body.roles ?? []].flat().filter((k) => ROLE_ORDER.includes(k)),
      errors: fieldErrors(parsed.error),
    });
  }
  const next = parsed.data.roles;

  // The service only insists that some admin remains. Removing your own admin role is
  // refused as well: one mis-click would lock you out of this very screen.
  if (user.id === req.user.id && user.roles.includes(ROLES.ADMIN) && !next.includes(ROLES.ADMIN)) {
    return renderRoles(req, res, user, { selected: next, errors: { roles: "You can't remove your own Admin role. Ask another admin to do it." } });
  }

  const unchanged = [...next].sort().join() === [...user.roles].sort().join();
  try {
    await setUserRoles(user.id, next, req);
  } catch (err) {
    if (err instanceof HttpError && err.status < 500) return renderRoles(req, res, user, { selected: next, errors: { roles: err.message } });
    throw err;
  }
  if (unchanged) flash(req, 'info', `No changes: ${user.name}'s roles are the same.`);
  else flash(req, 'success', `${user.name} can now work as ${roleNames(next, await loadRoles())}.`);
  return res.redirect(303, '/admin/team');
});

// ---------------------------------------------------------------------------------
// Confirmation pages and changes for each action

/**
 * The Team screen never signs out, resets or disables the signed-in admin's own
 * account: by accident that would lock them out mid-task. Those controls for your own
 * account are on Your account.
 */
function refuseSelf(req, res, user) {
  if (user.id !== req.user.id) return false;
  flash(req, 'error', 'To change your own sign-in, use Your account instead.');
  res.redirect(303, '/admin/team');
  return true;
}

for (const [name, act] of Object.entries(ACTIONS)) {
  const guards = act.mfa ? [canManage, recentMfa] : [canManage];

  router.get(`/team/:id/${name}`, ...guards, async (req, res) => {
    const user = await findUser(req.params.id);
    if (refuseSelf(req, res, user)) return;
    const invite = await inviteFor(user);
    if (!act.applies(user, invite)) return res.redirect(303, '/admin/team');
    return res.renderPage(
      'admin/team/confirm',
      { ...act.confirm(user, invite), action: `/admin/team/${user.id}/${name}`, cancelHref: '/admin/team' },
      { layout: 'admin' },
    );
  });

  router.post(`/team/:id/${name}`, ...guards, async (req, res) => {
    const user = await findUser(req.params.id);
    if (refuseSelf(req, res, user)) return;
    const invite = await inviteFor(user);
    if (!act.applies(user, invite)) {
      flash(req, 'info', 'Nothing to change: someone may have done this already.');
      return res.redirect(303, '/admin/team');
    }
    try {
      const result = await act.apply(req, user, invite);
      const outcome = typeof result === 'string' ? { type: 'success', message: result } : result;
      flash(req, outcome.type, outcome.message);
    } catch (err) {
      // The service's refusals (the last admin, an invite still pending) are plain
      // sentences written for people; anything else is a real failure.
      if (!(err instanceof HttpError) || err.status >= 500) throw err;
      flash(req, 'error', err.message);
    }
    return res.redirect(303, '/admin/team');
  });
}

export default router;
