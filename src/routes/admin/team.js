// Admin → Team (brief §2.6, prototype #a-team): two tabs.
//   People: everyone who can sign in (name, role, projects, last active); choosing one
//     opens their panel (?person=, server-drawn; split-panel.js swaps it in place) with
//     email, phone, role, projects, last activity, sign-in set-up and entries sent, and
//     Change role, Send new invite (also how a password is reset) and Deactivate. The
//     Invite someone card sits beside the list: email and role (Field staff, Admin,
//     Website editor).
//   Field app help: the Contact us messages from the field app (?message=, opened in a
//     full-screen dialog: final polish R24), with Reply (by email; an unsent reply is
//     kept as the author's own draft), Mark as answered / new, Mark as unread and Pin.
// Admin only (team.manage). The rules (last admin, invite tokens, roles granted on
// acceptance, ending sessions) and their audit rows live in services/users.js; the read
// models in services/team.js and services/field-help.js; this file is the screens.
//
// Every destructive action is a link to its own confirmation page rather than a button
// with a pop-up: it works without JavaScript, a mis-tap on a phone costs nothing, and it
// gives requireRecentMfa somewhere to come back to. Role changes, MFA resets, invites,
// new sign-up links and details changes re-check MFA when the last check is older than
// 15 minutes (§15).

import { Router } from 'express';
import { z } from 'zod';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { ROLES, can } from '../../middleware/roles.js';
import { sendEmail } from '../../services/email.js';
import { getSetting } from '../../services/settings.js';
import {
  countNewHelpMessages,
  getHelpMessage,
  listHelpMessages,
  markHelpOpened,
  replyToHelpMessage,
  saveHelpDraft,
  setHelpPin,
  setHelpRead,
  setHelpStatus,
} from '../../services/field-help.js';
import { adminLinks } from '../../admin/nav.js';
import { INVITE_CHOICES, ROLE_CHOICES, choiceForRoles, getPerson, lastActiveText, latestInvites, listPeople, roleText, rolesForChoice } from '../../services/team.js';
import {
  INVITE_DAYS,
  createInvite,
  getUser,
  getUserByEmail,
  lockState,
  mfaRequired,
  normalizeEmail,
  resetMfa,
  setUserRoles,
  setUserStatus,
  signOutEverywhere,
  unlockAccount,
  updateUserDetails,
  withdrawInvite,
} from '../../services/users.js';
import { dateTimeFormat } from '../../admin/format.js';

const router = Router();
const canManage = requireCan('team.manage');
const recentMfa = requireRecentMfa(15);

/** ['field', 'editor'] → "Website editor + field app" (the Team screen's words). */
const roleNames = (keys) => roleText(keys);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

async function findUser(rawId) {
  const parsed = idParam.safeParse(rawId);
  const user = parsed.success ? await getUser(parsed.data) : null;
  if (!user) throw new HttpError(404, 'not_found', 'That person was not found.');
  return { ...user, name: user.displayName ?? user.email, lock: await lockState(user.id) };
}

async function inviteFor(user) {
  if (user.status !== 'invited') return null;
  const email = normalizeEmail(user.email);
  return (await latestInvites([email])).get(email) ?? null;
}

/** Dates in the staff time zone (§9.13). */
async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const dateTime = dateTimeFormat(timeZone);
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
  const fmt = await formatter();
  const result = await sendEmail({
    to: email,
    templateKey: 'staff_invite',
    data: {
      inviter: req.user.displayName || req.user.email,
      roles: roleNames(roleKeys),
      link: invite.url,
      expires: fmt.date(invite.expiresAt),
    },
    related: { type: 'invite', id: invite.inviteId },
  });
  if (result.status === 'sent') return { type: 'success', message: `Email sent to ${email}.` };
  // House rule 19 (email-mail requests 12): mail not ready is not an error.
  if (result.status === 'held') {
    return { type: 'info', message: `Link created for ${email}. Email isn't set up yet, so it was not sent; copy the link.` };
  }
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

/**
 * How this person signs in again after Sign out all devices, in words that fit their
 * account: a field account that needs no sign-in code (require_mfa_for_field off and no
 * code app set up, DECISIONS §44) comes back with its password alone; everyone else with the
 * password and a sign-in code. Only people who may use the field app (field staff and
 * admins) can have posts waiting on a phone. `u.signInNeedsCode` is filled in by the
 * confirmation page (mfaRequired); the Team panel only reads the button.
 */
function signOutLines(u) {
  const needsCode = u.signInNeedsCode ?? true;
  const later = u.status === 'disabled' ? ', once the account is reactivated' : '';
  const again = needsCode
    ? `signing in again with their password and a sign-in code${later}`
    : `signing in again on that phone with their password alone${later} (this account doesn't use a sign-in code)`;
  if (!can({ roles: u.roles ?? [] }, 'field.use')) {
    return ['Use this when a phone or computer is lost or stolen. Everywhere they are signed in ends straight away.', `They can come back by ${again}.`];
  }
  return [
    'Use this when a phone or computer is lost or stolen. Everywhere they are signed in ends straight away, and a lost phone can no longer send posts or download anything new.',
    `Posts saved on a field phone but not yet sent stay on that phone. They can only be sent after ${again}.`,
  ];
}

const ACTIONS = {
  'sign-out': {
    mfa: false,
    applies: (u) => u.status !== 'invited',
    confirm: (u) => ({
      title: 'Sign out all devices',
      heading: `Sign ${u.name} out on all devices?`,
      lines: signOutLines(u),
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
      title: 'Send new invite',
      heading: `Send ${u.name} a new invite?`,
      lines: [
        'Use this when they have forgotten their password, or lost their phone and their recovery codes.',
        `They get an email with a link that works for ${INVITE_DAYS} days. With it they choose a new password and set up the sign-in code app again. Until they use it, their current password keeps working.`,
      ],
      button: 'Send new invite',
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
      title: 'Send new invite',
      heading: `Send the invite to ${u.email} again?`,
      lines: [`A new email goes out with a new link that works for ${INVITE_DAYS} days.`, 'The link in any earlier invite email stops working.'],
      button: 'Send new invite',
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
  // Final polish R27: Unlock now clears what can be cleared (services/users.js
  // unlockAccount): the database-held locks and this server's own password locks. A lock
  // another server holds lapses on its own, and the page says so.
  unlock: {
    mfa: true,
    applies: (u) => u.status === 'active' && Boolean(u.lock?.locked),
    confirm: (u) => ({
      title: 'Unlock now',
      heading: `Unlock ${u.name}'s account now?`,
      lines: [
        'This ends the lock from wrong sign-in codes, the limit on wrong passwords for the whole account, and the locks this server holds for wrong passwords from particular places.',
        'If the website runs on more than one server, a lock another server holds for wrong passwords from one place ends on its own, at most 24 hours after it started.',
        'Use it when you know it was them, for example after a phone call. If it might not have been them, ask them to change their password once they are in.',
      ],
      button: 'Unlock now',
      danger: false,
    }),
    async apply(req, u) {
      await unlockAccount(u.id, req);
      return `${u.name}'s account is unlocked on this server. A lock another server holds for wrong passwords from one place ends on its own (at most 24 hours).`;
    },
  },
  // Deactivate and Reactivate change who can sign in, so they ask for a sign-in code
  // from the last 15 minutes, as the same change in Data → Tables → Staff accounts does
  // (finding BB-5). Sign out and withdraw only take access away, so they don't.
  disable: {
    mfa: true,
    applies: (u) => u.status === 'active',
    confirm: (u) => ({
      title: 'Deactivate',
      heading: `Deactivate ${u.name}'s account?`,
      lines: [
        `${u.name} won't be able to sign in, and is signed out on every phone and computer straight away.`,
        'Any sign-up link they were sent stops working too.',
        'Nothing they made is deleted. You can reactivate the account later.',
      ],
      button: 'Deactivate',
      danger: true,
    }),
    async apply(req, u) {
      // setUserStatus also ends any open sign-up link in the same transaction: one sent
      // while they were active would otherwise, once used, turn the account back on.
      await setUserStatus(u.id, 'disabled', req);
      return `${u.name}'s account is deactivated and they have been signed out everywhere.`;
    },
  },
  enable: {
    mfa: true,
    applies: (u) => u.status === 'disabled',
    confirm: (u) => ({
      title: 'Reactivate',
      heading: `Reactivate ${u.name}'s account?`,
      lines: [`${u.name} will be able to sign in again with their password and sign-in code.`],
      button: 'Reactivate',
      danger: false,
    }),
    async apply(req, u) {
      await setUserStatus(u.id, 'active', req);
      return `${u.name}'s account is active again.`;
    },
  },
};


// ---------------------------------------------------------------------------------
// Tabs, the person panel and the shapes the views read

function tabs(current, helpCount) {
  return [
    { key: 'people', label: 'People', href: '/admin/team', current: current === 'people' },
    { key: 'help', label: 'Field app help', href: '/admin/team/help', count: helpCount, countText: `${helpCount} new`, current: current === 'help' },
  ];
}

/** Everything the person panel shows, in words, with the actions that apply. */
async function personPanel(req, person, { timeZone, fmt } = {}) {
  const isSelf = person.id === req.user.id;
  const invite = person.invite;
  const actions = isSelf
    ? []
    : Object.entries(ACTIONS)
        .filter(([, a]) => a.applies({ ...person, name: person.name }, invite))
        .map(([name, a]) => ({ name, href: `/admin/team/${person.id}/${name}`, label: a.confirm({ ...person, name: person.name }, invite).button, danger: a.confirm({ ...person, name: person.name }, invite).danger }));
  const main = actions.filter((a) => ['unlock', 'new-link', 'resend', 'disable', 'enable'].includes(a.name));
  const other = actions.filter((a) => !main.includes(a));
  let signIn;
  if (person.signIn.mfaOn) signIn = 'On';
  else if (!person.signIn.needed) signIn = 'Not needed (field staff)';
  else signIn = person.status === 'invited' ? 'Set up when they accept the invite' : 'Not set up yet: asked at their next sign-in';
  let inviteText = null;
  if (person.status === 'invited') {
    if (!invite) inviteText = 'No invite link';
    else if (invite.open) inviteText = `Invited as ${roleText(invite.roles)} · link works until ${fmt.date(invite.expiresAt)}`;
    else inviteText = 'Link expired or withdrawn';
  }
  const e = person.entries;
  return {
    ...person,
    isSelf,
    joinedText: new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone }).format(new Date(person.createdAt)),
    lastActiveText: lastActiveText(person.lastActiveAt, person.lastActiveApp, { timeZone, withApp: true }),
    signInText: signIn,
    lockedText: lockWords(person.lock, fmt),
    inviteText,
    entriesText: e.sent ? `${e.sent} · ${e.sentBack} sent back · ${e.waiting} waiting` : 'None yet',
    canChangeRole: !isSelf && person.status !== 'disabled',
    canEditDetails: !isSelf,
    mainActions: main,
    otherActions: other,
  };
}

const withLock = async (person) => (person ? { ...person, lock: await lockState(person.id) } : null);

/** What the panel says about a locked account (R27), or null. */
function lockWords(lock, fmt) {
  if (!lock?.locked) return null;
  const parts = [];
  if (lock.lockedUntil) parts.push(`locked after too many wrong sign-in codes, until ${fmt.dateTime(lock.lockedUntil)}`);
  if (lock.addressLocks) parts.push(`wrong passwords locked it from ${lock.addressLocks === 1 ? 'one place' : `${lock.addressLocks} places`}`);
  if (lock.ceiling) parts.push('too many wrong passwords: it only signs in from places it has used before');
  const text = parts.join('; ');
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

async function timeZoneOf() {
  return (await getSetting('staff_time_zone')) || 'Pacific/Guadalcanal';
}

// ---------------------------------------------------------------------------------
// People

const inviteSchema = z.object({
  email: z
    .string({ error: 'Enter their email address.' })
    .trim()
    .toLowerCase()
    .min(1, 'Enter their email address.')
    .max(254, 'That email address is too long.')
    .pipe(z.email('Enter a full email address, like name@example.org.')),
  role: z.enum(INVITE_CHOICES, { error: 'Choose what they will be.' }),
});

function fieldErrors(zodError) {
  const out = {};
  for (const issue of zodError.issues) out[issue.path[0]] ??= issue.message;
  return out;
}

async function renderPeople(req, res, { invite = { values: { email: '', role: 'field' }, errors: {} } } = {}) {
  const [people, helpCount, fmt, timeZone] = await Promise.all([listPeople(), countNewHelpMessages(), formatter(), timeZoneOf()]);
  const selectedId = /^\d{1,15}$/.test(String(req.query.person ?? '')) ? Number(req.query.person) : null;
  const person = selectedId ? await withLock(await getPerson(selectedId)) : null;
  if (Object.keys(invite.errors).length) res.status(422);
  return res.renderPage(
    'admin/team/people',
    {
      title: 'Team',
      tabs: tabs('people', helpCount),
      rows: people.map((p) => ({
        ...p,
        isSelf: p.id === req.user.id,
        lastActiveText: lastActiveText(p.lastActiveAt, p.lastActiveApp, { timeZone }),
        panelHref: `/admin/team?person=${p.id}#person`,
        selected: p.id === person?.id,
      })),
      panel: person ? await personPanel(req, person, { timeZone, fmt }) : null,
      panelMissing: selectedId !== null && !person,
      invite,
      choices: ROLE_CHOICES.filter((c) => !c.existingOnly),
      inviteDays: INVITE_DAYS,
    },
    { layout: 'admin' },
  );
}

router.get('/team', canManage, (req, res) => renderPeople(req, res));

router.get('/team/:id/panel', canManage, async (req, res, next) => {
  if (!/^\d{1,15}$/.test(req.params.id)) return next();
  const person = await withLock(await getPerson(req.params.id));
  if (!person) throw new HttpError(404, 'not_found', 'That person was not found.');
  const [fmt, timeZone] = await Promise.all([formatter(), timeZoneOf()]);
  res.set('Cache-Control', 'private, no-store');
  return res.render('admin/team/_person', { panel: await personPanel(req, person, { timeZone, fmt }) });
});

// ---------------------------------------------------------------------------------
// Inviting (the card on People)

router.post('/team/invite', canManage, recentMfa, async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body);
  const values = { email: String(req.body?.email ?? '').slice(0, 254), role: INVITE_CHOICES.includes(req.body?.role) ? req.body.role : '' };
  if (!parsed.success) return renderPeople(req, res, { invite: { values, errors: fieldErrors(parsed.error) } });
  const { email, role } = parsed.data;
  // Someone who already has an account gets a clearer message than the service's
  // generic refusal; an address that was only invited simply gets a fresh invite with
  // the role chosen now.
  const existing = await getUserByEmail(email);
  if (existing && existing.status !== 'invited') {
    return renderPeople(req, res, {
      invite: {
        values: { email, role },
        errors: {
          email:
            existing.status === 'disabled'
              ? 'This person already has an account, but it is deactivated. Find them in the list and choose Reactivate.'
              : 'This person already has an account. Find them in the list to change their role.',
        },
      },
    });
  }
  const roles = rolesForChoice(role, false);
  const invite = await createInvite({ email, roles, invitedBy: req.user.id }, req);
  const outcome = await emailInvite(req, invite, { email, roleKeys: roles });
  flash(req, outcome.type, outcome.message);
  return res.redirect(303, `/admin/team?person=${invite.userId}#person`);
});

// ---------------------------------------------------------------------------------
// Change role

/**
 * The roles someone holds for Change role: their own, or, while they are invited, the
 * roles their invite will grant (an invited View only account keeps View only on offer).
 */
async function heldRoles(user) {
  if (user.status !== 'invited') return user.roles;
  return (await inviteFor(user))?.roles ?? [];
}

async function renderRoles(req, res, user, { selected, errors = {} }) {
  if (Object.keys(errors).length) res.status(422);
  // View only only for someone who already holds it, also when a refused form
  // comes back asking for it.
  const held = await heldRoles(user);
  const choices = ROLE_CHOICES.filter((c) => !c.existingOnly || held.includes(c.value));
  return res.renderPage(
    'admin/team/roles',
    { title: `Change ${user.name}'s role`, person: user, choices, selected, errors, isSelf: user.id === req.user.id, invited: user.status === 'invited' },
    { layout: 'admin' },
  );
}

router.get('/team/:id/roles', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  return renderRoles(req, res, user, { selected: choiceForRoles(await heldRoles(user)) });
});

router.post('/team/:id/roles', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  const role = String(req.body?.role ?? '');
  const alsoField = req.body?.alsoField === '1';
  const held = await heldRoles(user);
  const allowed = ROLE_CHOICES.filter((c) => !c.existingOnly || held.includes(c.value)).map((c) => c.value);
  if (!allowed.includes(role)) return renderRoles(req, res, user, { selected: { role, alsoField }, errors: { role: 'Choose what they will be.' } });
  const next = rolesForChoice(role, alsoField);

  // The service only insists that some admin remains. Removing your own admin role is
  // refused as well: one mis-click would lock you out of this very screen.
  if (user.id === req.user.id && user.roles.includes(ROLES.ADMIN) && !next.includes(ROLES.ADMIN)) {
    return renderRoles(req, res, user, { selected: { role, alsoField }, errors: { role: "You can't remove your own Admin role. Ask another admin to do it." } });
  }

  // Someone invited but not signed up yet gets the invite again, with the new role
  // (the roles are granted when the invite is accepted).
  if (user.status === 'invited') {
    const invite = await createInvite({ email: user.email, roles: next, invitedBy: req.user.id }, req);
    const outcome = await emailInvite(req, invite, { email: user.email, roleKeys: next });
    flash(req, outcome.type, `Invite sent again with the new role (${roleText(next)}). ${outcome.message}`);
    return res.redirect(303, `/admin/team?person=${user.id}#person`);
  }

  const unchanged = [...next].sort().join() === [...user.roles].sort().join();
  try {
    await setUserRoles(user.id, next, req);
  } catch (err) {
    if (err instanceof HttpError && err.status < 500) return renderRoles(req, res, user, { selected: { role, alsoField }, errors: { role: err.message } });
    throw err;
  }
  if (unchanged) flash(req, 'info', `No changes: ${user.name}'s role is the same.`);
  else flash(req, 'success', `${user.name} is now ${roleText(next)}.`);
  return res.redirect(303, `/admin/team?person=${user.id}#person`);
});

// ---------------------------------------------------------------------------------
// Edit details (name, email, phone) of someone else; your own are in Settings

async function renderDetails(req, res, user, { values, errors = {} }, status = 200) {
  res.status(status);
  return res.renderPage('admin/team/details', { title: `Edit ${user.name}'s details`, person: user, values, errors }, { layout: 'admin' });
}

function refuseOwnDetails(req, res, user) {
  if (user.id !== req.user.id) return false;
  flash(req, 'info', 'Change your own details in Settings → Your account.');
  res.redirect(303, '/admin/settings');
  return true;
}

router.get('/team/:id/details', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  if (refuseOwnDetails(req, res, user)) return;
  const person = await getPerson(user.id);
  return renderDetails(req, res, user, { values: { displayName: user.displayName ?? '', email: user.email, phone: person?.phone ?? '' } });
});

router.post('/team/:id/details', canManage, recentMfa, async (req, res) => {
  const user = await findUser(req.params.id);
  if (refuseOwnDetails(req, res, user)) return;
  const values = { displayName: String(req.body?.displayName ?? '').slice(0, 200), email: String(req.body?.email ?? '').slice(0, 254), phone: String(req.body?.phone ?? '').slice(0, 60) };
  try {
    const out = await updateUserDetails(user.id, values, req, { byAdmin: true });
    flash(req, out.changed ? 'success' : 'info', out.changed ? `${values.displayName || user.name}'s details are saved.` : 'Nothing changed.');
    return res.redirect(303, `/admin/team?person=${user.id}#person`);
  } catch (err) {
    if (err instanceof z.ZodError) return renderDetails(req, res, user, { values, errors: fieldErrors(err) }, 422);
    if (err instanceof HttpError && err.status < 500) return renderDetails(req, res, user, { values, errors: { [err.details?.field ?? 'email']: err.message } }, err.status === 409 ? 409 : 422);
    throw err;
  }
});

// ---------------------------------------------------------------------------------
// Field app help (final polish R24: the whole row opens the message in a full-screen
// dialog; Mark as unread and Pin instead of Send new invite; reply drafts per author)

const helpWhen = (fmt) => (d) => (d ? fmt.dateTime(d) : '');
const helpHref = (id) => `/admin/team/help?message=${String(id).toLowerCase()}#message`;

async function renderHelp(req, res, { replyValue = null, replyError = null, messageId = null } = {}, status = 200) {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const asked = messageId ?? req.query.message;
  const selectedId = UUID.test(String(asked ?? '')) ? String(asked).toLowerCase() : null;
  // Opening a message (its address, after a form, or a reply refused) marks it read.
  if (selectedId && status < 400) await markHelpOpened(selectedId, { user: req.user }).catch(() => false);
  const [list, helpCount, fmt] = await Promise.all([listHelpMessages({ page, userId: req.user.id }), countNewHelpMessages(), formatter()]);
  const message = selectedId ? await getHelpMessage(selectedId, { userId: req.user.id }) : null;
  const when = helpWhen(fmt);
  res.status(status);
  return res.renderPage(
    'admin/team/help',
    {
      title: 'Team: field app help',
      tabs: tabs('help', helpCount),
      list: {
        ...list,
        rows: list.rows.map((m) => ({ ...m, whenText: when(m.sentAt), panelHref: `/admin/team/help?message=${m.id}${list.page > 1 ? `&page=${list.page}` : ''}#message`, selected: m.id === message?.id })),
        prevHref: list.page > 1 ? `/admin/team/help?page=${list.page - 1}` : null,
        nextHref: list.page < list.pageCount ? `/admin/team/help?page=${list.page + 1}` : null,
      },
      panel: message ? helpPanel(message, fmt) : null,
      panelMissing: selectedId !== null && !message,
      // The box starts from what was just refused, else from this person's own draft.
      replyValue: replyValue ?? message?.draft ?? '',
      replyError,
    },
    { layout: 'admin' },
  );
}

function helpPanel(m, fmt) {
  const when = helpWhen(fmt);
  const apart = m.receivedAt && m.sentAt && Math.abs(new Date(m.receivedAt) - new Date(m.sentAt)) > 10 * 60_000;
  return {
    ...m,
    sentText: when(m.sentAt),
    receivedText: apart ? when(m.receivedAt) : null,
    statusText: m.status === 'answered' ? `Answered${m.answeredBy ? ` by ${m.answeredBy}` : ''}${m.answeredAt ? `, ${fmt.date(m.answeredAt)}` : ''}` : 'New',
    pinnedText: m.pinned ? `Pinned${m.pinnedBy ? ` by ${m.pinnedBy}` : ''}${m.pinnedAt ? `, ${fmt.date(m.pinnedAt)}` : ''}` : null,
    personHref: adminLinks.team.person(m.user.id),
    deactivated: m.user.status === 'disabled',
    replies: m.replies.map((r) => ({ ...r, whenText: when(r.createdAt) })),
  };
}

const notFoundMessage = () => new HttpError(404, 'not_found', 'That message was not found.');

router.get('/team/help', canManage, (req, res) => renderHelp(req, res));

router.get('/team/help/:id/panel', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  await markHelpOpened(req.params.id, { user: req.user }).catch(() => false);
  const message = await getHelpMessage(req.params.id, { userId: req.user.id });
  if (!message) throw notFoundMessage();
  res.set('Cache-Control', 'private, no-store');
  return res.render('admin/team/_help-message', { panel: helpPanel(message, await formatter()), replyValue: message.draft ?? '', replyError: null });
});

router.post('/team/help/:id/reply', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  const body = String(req.body?.body ?? '');
  try {
    const out = await replyToHelpMessage(req.params.id, body, { user: req.user, req });
    flash(
      req,
      out.emailStatus === 'sent' ? 'success' : 'info',
      out.emailStatus === 'sent'
        ? 'Reply sent.'
        : out.emailStatus === 'held'
          ? "Reply saved. Email isn't set up yet, so it was not sent."
          : 'Reply saved. Email sending is not switched on here, so it was written to the server log instead of being sent.',
    );
    return res.redirect(303, helpHref(req.params.id));
  } catch (err) {
    if (err instanceof z.ZodError) {
      return renderHelp(req, res, { messageId: req.params.id, replyValue: body.slice(0, 5000), replyError: err.issues[0]?.message ?? 'Write your reply.' }, 422);
    }
    if (err instanceof HttpError && err.status !== 404 && (err.status < 500 || err.code === 'email_failed')) {
      return renderHelp(req, res, { messageId: req.params.id, replyValue: body.slice(0, 5000), replyError: err.message }, err.status);
    }
    throw err;
  }
});

/**
 * Keep the signed-in admin's unsent reply (R24). Three callers: team.js while typing
 * (JSON with X-CSRF-Token: answers JSON), the no-JS "Save draft" button (a form: back to
 * the message), and sendBeacon when the page goes away (urlencoded with _csrf and
 * beacon=1: answers 204). An empty body deletes the draft.
 */
router.post('/team/help/:id/draft', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  const body = typeof req.body?.body === 'string' ? req.body.body : '';
  const asJson = req.is('application/json');
  let out;
  try {
    out = await saveHelpDraft(req.params.id, body, { user: req.user, afterReplyId: req.body?.after_reply ?? null });
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    const message = err.issues[0]?.message ?? 'A reply is at most 5,000 characters.';
    if (asJson || req.body?.beacon === '1') return res.status(422).json({ error: { code: 'invalid_input', message } });
    return renderHelp(req, res, { messageId: req.params.id, replyValue: body.slice(0, 5000), replyError: err.issues[0]?.message }, 422);
  }
  if (asJson) return res.json({ saved: out.saved, deleted: out.deleted, replied: Boolean(out.replied) });
  if (req.body?.beacon === '1') return res.status(204).end();
  if (out.replied) flash(req, 'info', 'You have replied since this page was opened, so no draft was kept.');
  else flash(req, 'success', out.saved ? 'Draft saved. Only you can see it.' : 'Draft deleted.');
  return res.redirect(303, helpHref(req.params.id));
});

router.post('/team/help/:id/status', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  const status = String(req.body?.status ?? '');
  try {
    const out = await setHelpStatus(req.params.id, status, { user: req.user, req });
    flash(req, out.changed ? 'success' : 'info', out.changed ? (status === 'answered' ? 'Marked as answered.' : 'Marked as new.') : 'Nothing changed.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, helpHref(req.params.id));
});

// Mark as unread goes back to the list: reopening the message would mark it read again.
router.post('/team/help/:id/read', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  const read = String(req.body?.read ?? '') === '1';
  const out = await setHelpRead(req.params.id, read, { user: req.user });
  if (read) {
    flash(req, out.changed ? 'success' : 'info', out.changed ? 'Marked as read.' : 'Nothing changed.');
    return res.redirect(303, helpHref(req.params.id));
  }
  flash(req, out.changed ? 'success' : 'info', out.changed ? 'Marked as unread.' : 'Nothing changed.');
  return res.redirect(303, '/admin/team/help');
});

router.post('/team/help/:id/pin', canManage, async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFoundMessage();
  const pin = String(req.body?.pin ?? '') === '1';
  const out = await setHelpPin(req.params.id, pin, { user: req.user });
  flash(req, out.changed ? 'success' : 'info', out.changed ? (pin ? 'Pinned: it stays at the top of the list.' : 'Unpinned.') : 'Nothing changed.');
  return res.redirect(303, helpHref(req.params.id));
});

// ---------------------------------------------------------------------------------
// Confirmation pages and changes for each action

/**
 * The Team screen never signs out, resets or deactivates the signed-in admin's own
 * account: by accident that would lock them out mid-task. Those controls for your own
 * account are in Settings → Your account.
 */
function refuseSelf(req, res, user) {
  if (user.id !== req.user.id) return false;
  flash(req, 'error', 'To change your own sign-in, use Settings → Your account instead.');
  res.redirect(303, '/admin/team');
  return true;
}

for (const [name, act] of Object.entries(ACTIONS)) {
  const guards = act.mfa ? [canManage, recentMfa] : [canManage];

  router.get(`/team/:id/${name}`, ...guards, async (req, res) => {
    const user = await findUser(req.params.id);
    if (refuseSelf(req, res, user)) return;
    const invite = await inviteFor(user);
    const back = `/admin/team?person=${user.id}#person`;
    if (!act.applies(user, invite)) return res.redirect(303, back);
    // The words may depend on how this person signs in (Sign out all devices).
    const who = { ...user, signInNeedsCode: await mfaRequired(user) };
    return res.renderPage('admin/team/confirm', { ...act.confirm(who, invite), action: `/admin/team/${user.id}/${name}`, fields: {}, cancelHref: back }, { layout: 'admin' });
  });

  router.post(`/team/:id/${name}`, ...guards, async (req, res) => {
    const user = await findUser(req.params.id);
    if (refuseSelf(req, res, user)) return;
    const invite = await inviteFor(user);
    const back = `/admin/team?person=${user.id}#person`;
    if (!act.applies(user, invite)) {
      flash(req, 'info', 'Nothing to change: someone may have done this already.');
      return res.redirect(303, back);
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
    return res.redirect(303, back);
  });
}

// Old addresses (301) are answered by the admin shell's redirect table
// (src/admin/redirects/team.js, MASTER_PLAN §3.2).

export default router;
