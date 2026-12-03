// Admin → Settings (brief §2.11, prototype #a-settings): four tabs.
//   Your account (everyone): name, email (read-only: it is how you sign in; an admin
//     changes it in Team), phone, Change password, the sign-in code app (move it to a
//     new phone), recovery codes and "sign out everywhere" (moved here from the old
//     Your account page, whose addresses answer 301).
//   Notifications (everyone): which staff emails you get (services/preferences.js; role
//     defaults until you choose; not audited: a personal choice).
//   Display (everyone): text size, high contrast, reduce motion for the admin, applied
//     to every admin page by the layout (res.locals.adminDisplay).
//   Organization (admins, settings.manage): the team inbox (settings.notification_email),
//     the replies to forms (auto_reply_enabled and inquiry_response_business_days, moved
//     here from Inquiries → Automatic emails, final polish R8: Late, the Dashboard and
//     Data still read them), and the three switches other screens read (R8, D5, R14):
//     Send news (news_sending_enabled), Send project updates (project_updates_enabled)
//     and AI drafting (ai_features_enabled). All audited as settings.update; each form
//     saves only its own fields (`form`: inbox, replies, sending).
// Every other setting is fixed (brief §2.11 "Removed from the screen"): the 2026-12-02
// migration set them once, they keep their rows and readers, and an admin can change
// one only in Data → Tables → Settings (audited), the documented emergency path for
// require_mfa_for_field.
//
// Every form works without JavaScript (POST + 303 + status line); preferences.js
// autosaves Notifications and Display through the same POST addresses with JSON.
//
// Guards: app.js already keeps everyone without an admin-site role out of /admin
// (field-only accounts never get here). Each route here then asks for admin.home
// (every admin-site role) or settings.manage (admins). Moving the code app and making
// new recovery codes also need a sign-in code from the last 15 minutes (requireRecentMfa,
// §15). The account services (password, code app, recovery codes) are in
// services/users.js; the organization switches in services/settings.js; personal
// preferences in services/preferences.js. Views: src/views/admin/settings/*.ejs.
// Tables: users, mfa_recovery_codes, session (counted for "Signed in on N devices"),
// settings, user_preferences, audit_log.

import { Router } from 'express';
import { ZodError } from 'zod';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { ROLE_LABELS, ROLE_ORDER, can } from '../../middleware/roles.js';
import { getSettings, setSettings } from '../../services/settings.js';
import { NOTIFY_KINDS, TEXT_SIZES, getPreferences, setDisplayPreferences, setNotificationPreferences } from '../../services/preferences.js';
import {
  RECOVERY_CODE_COUNT,
  changePassword,
  enrolmentDetails,
  getUser,
  moveMfaApp,
  newMfaSecret,
  regenerateRecoveryCodes,
  remainingRecoveryCodes,
  updateUserDetails,
} from '../../services/users.js';

const router = Router();
const canUse = requireCan('admin.home');
const canManage = requireCan('settings.manage');
const recentMfa = requireRecentMfa(15);

/** "Low" from this many unused codes, so people make new ones before they run out. */
const LOW_CODES = 3;

/** What each notification says under its name (prototype #st-notify). */
const NOTIFY_HELP = Object.freeze({
  inquiries: 'Each time someone fills in a form on the website',
  entries: 'When workers send entries (at most one email every 15 minutes)',
  field_help: 'When a worker uses Contact us in Rise On The Go',
  applications: 'When a university team applies',
  weekly_summary: 'Mondays: what’s waiting and what’s overdue',
});

const TEXT_SIZE_LABELS = Object.freeze({ small: 'Small', normal: 'Normal', large: 'Large' });

/** Render one Settings view inside the admin layout (sidebar, header, display preferences). */
function render(res, view, locals) {
  return res.renderPage(`admin/settings/${view}`, locals, { layout: 'admin' });
}

/** A one-time status line on the next page (app.js saves the session before the redirect). */
function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** The four tabs (Organization for admins only). */
function tabsFor(user, current) {
  return [
    { key: 'account', label: 'Your account', href: '/admin/settings' },
    { key: 'notifications', label: 'Notifications', href: '/admin/settings/notifications' },
    { key: 'display', label: 'Display', href: '/admin/settings/display' },
    ...(can(user, 'settings.manage') ? [{ key: 'organization', label: 'Organization', href: '/admin/settings/organization' }] : []),
  ].map((t) => ({ ...t, current: t.key === current }));
}

/** ['viewer', 'field'] → "View only + Rise On The Go" (the Team screen's words). */
function roleText(roles) {
  const main = ROLE_ORDER.find((r) => roles.includes(r));
  if (!main) return 'No role yet';
  return main !== 'field' && roles.includes('field') ? `${ROLE_LABELS[main]} + Rise On The Go` : ROLE_LABELS[main];
}

/** Field messages from a zod error or a service HttpError that names its field. */
function fieldErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500) {
    if (err.details?.fields) return err.details.fields;
    return { [err.details?.field ?? '_form']: err.message };
  }
  return null;
}

// True for preferences.js's fetch calls (Accept: application/json without text/html).
const wantsJson = (req) => (req.get('accept') ?? '').includes('application/json') && !(req.get('accept') ?? '').includes('text/html');

/** Live sessions for this person (sess.userId is indexed). Half-finished sign-ins are not counted. */
async function activeSessions(userId) {
  const row = await db('session').whereRaw(`sess ->> 'userId' = ?`, [String(userId)]).where('expire', '>', db.fn.now()).count({ n: '*' }).first();
  return Number(row?.n ?? 0);
}

// ---------------------------------------------------------------------------------
// Your account

/**
 * The Your account tab. `values` and `errors` are passed back when the details form is
 * refused, so the person's typing is kept; otherwise the stored name and phone are shown.
 */
async function renderAccount(req, res, { values = null, errors = {} } = {}, status = 200) {
  const me = await getUser(req.user.id);
  const phoneRow = await db('users').where({ id: req.user.id }).first('phone').catch(() => null);
  const [codesLeft, sessions] = await Promise.all([remainingRecoveryCodes(req.user.id), activeSessions(req.user.id)]);
  res.status(status);
  return render(res, 'account', {
    title: 'Settings',
    tabs: tabsFor(req.user, 'account'),
    me: { email: me.email, roleText: roleText(me.roles), mfaOn: me.mfaEnabled, fieldOnly: me.roles.every((r) => r === 'field') },
    values: values ?? { displayName: me.displayName ?? '', phone: phoneRow?.phone ?? '' },
    errors,
    codesLeft,
    codesTotal: RECOVERY_CODE_COUNT,
    codesLow: codesLeft <= LOW_CODES,
    sessions,
  });
}

// GET /admin/settings: Your account (every admin-site role).
router.get('/settings', canUse, (req, res) => renderAccount(req, res));

// POST /admin/settings/account: save your own name and phone (users.updateUserDetails,
// audited user.update without the phone number). A refused value → 422 with the form.
router.post('/settings/account', canUse, async (req, res) => {
  const values = { displayName: String(req.body?.displayName ?? '').slice(0, 200), phone: String(req.body?.phone ?? '').slice(0, 60) };
  try {
    // The email is how you sign in: never changed here, whatever the form sends.
    const out = await updateUserDetails(req.user.id, { displayName: values.displayName, phone: values.phone }, req, { byAdmin: false });
    flash(req, out.changed ? 'success' : 'info', out.changed ? 'Your details are saved.' : 'Nothing changed.');
    return res.redirect(303, '/admin/settings');
  } catch (err) {
    const errors = fieldErrors(err);
    if (!errors) throw err;
    return renderAccount(req, res, { values, errors }, 422);
  }
});

// --- Change password

/** The Change password page; `errors` maps a field name to its message. */
function renderPassword(req, res, errors = {}, status = 200) {
  res.status(status);
  return render(res, 'password', { title: 'Change your password', tabs: tabsFor(req.user, 'account'), errors });
}

router.get('/settings/account/password', canUse, (req, res) => renderPassword(req, res));

/**
 * POST /admin/settings/account/password: users.changePassword checks the current
 * password (counted toward the per-address lock, 423 when locked), the new one against
 * §15, then saves it and ends every other session (audited user.password_change). The
 * passwords are never echoed back into the form.
 */
router.post('/settings/account/password', canUse, async (req, res) => {
  const current = String(req.body?.current ?? '');
  const password = String(req.body?.password ?? '');
  const confirm = String(req.body?.passwordConfirm ?? '');
  if (!current) return renderPassword(req, res, { current: 'Enter your current password.' }, 422);
  if (password !== confirm) return renderPassword(req, res, { passwordConfirm: 'The two new passwords don’t match.' }, 422);
  try {
    const out = await changePassword(req.user.id, { current, next: password }, req);
    flash(req, 'success', out.sessionsEnded ? 'Password changed. You were signed out on your other devices.' : 'Password changed.');
    return res.redirect(303, '/admin/settings');
  } catch (err) {
    const errors = fieldErrors(err);
    if (!errors) throw err;
    return renderPassword(req, res, errors, err.status);
  }
});

// --- Move the sign-in code app to a new phone

/**
 * The Move-to-a-new-phone page. A new secret is made once and kept in the session
 * (encrypted, session.mfaMove) so a wrong code re-shows the same QR code. Someone with no
 * code app yet is sent back to Your account: they set one up at their next sign-in.
 */
async function renderCodeApp(req, res, error = null, status = 200) {
  const me = await getUser(req.user.id);
  if (!me.mfaEnabled) {
    flash(req, 'info', 'You haven’t set up a sign-in code app yet. You will be asked to the next time you sign in.');
    return res.redirect(303, '/admin/settings');
  }
  if (req.session.mfaMove?.userId !== me.id) req.session.mfaMove = { userId: me.id, secretEnc: newMfaSecret(me) };
  const { secretGrouped, qrDataUrl } = await enrolmentDetails(me, req.session.mfaMove.secretEnc);
  res.status(status);
  return render(res, 'code-app', { title: 'Move your sign-in code app to a new phone', tabs: tabsFor(req.user, 'account'), secretGrouped, qrDataUrl, error });
}

router.get('/settings/account/code-app', canUse, recentMfa, (req, res) => renderCodeApp(req, res));

// POST /admin/settings/account/code-app: a code from the new phone proves the new
// secret; users.moveMfaApp then replaces the old one (audited mfa.change_app). 409 when
// the session lost the pending secret, 401 for a wrong code.
router.post('/settings/account/code-app', canUse, recentMfa, async (req, res) => {
  const move = req.session.mfaMove;
  if (move?.userId !== req.user.id) return renderCodeApp(req, res, 'The set-up expired. Scan the new code below, then type the code your new phone shows.', 409);
  const out = await moveMfaApp(req.user.id, move.secretEnc, req.body?.code, req);
  if (!out.ok) return renderCodeApp(req, res, 'That code didn’t match. Use the code the new phone shows now.', 401);
  delete req.session.mfaMove;
  flash(req, 'success', 'Your sign-in codes now come from your new phone. The old phone’s codes stop working.');
  return res.redirect(303, '/admin/settings');
});

// --- Recovery codes and signing out everywhere (moved from the old Your account page)

// GET: a confirmation page (shared admin/team/confirm view), because making new codes
// cancels the printed ones. The POST below does the work.
router.get('/settings/account/recovery-codes', canUse, recentMfa, (req, res) =>
  res.renderPage(
    'admin/team/confirm',
    {
      title: 'Make new recovery codes',
      heading: 'Make new recovery codes?',
      lines: [
        `You get ${RECOVERY_CODE_COUNT} new codes. Each one lets you sign in once without your phone.`,
        'Your old recovery codes stop working straight away, including any you printed or wrote down.',
      ],
      action: '/admin/settings/account/recovery-codes',
      button: 'Make new codes',
      danger: false,
      cancelHref: '/admin/settings',
    },
    { layout: 'admin' },
  ),
);

router.post('/settings/account/recovery-codes', canUse, recentMfa, async (req, res) => {
  let codes;
  try {
    codes = await regenerateRecoveryCodes(req.user.id, req);
  } catch (err) {
    // 409 when the person has no sign-in code app yet: nothing to make codes for.
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', 'Set up your sign-in code app first: you will be asked to the next time you sign in.');
    return res.redirect(303, '/admin/settings');
  }
  // Rendered straight from the POST, never stored or redirected to: the plain codes
  // exist only in this response, which renderPage marks private and no-store.
  return render(res, 'recovery-codes', { title: 'Your new recovery codes', codes });
});

// GET: confirm "Sign out everywhere". The form posts to /logout with everywhere=1
// (routes/auth.js), which ends every session including this one.
router.get('/settings/account/sign-out-everywhere', canUse, (req, res) =>
  res.renderPage(
    'admin/team/confirm',
    {
      title: 'Sign out everywhere',
      heading: 'Sign out on every device?',
      lines: [
        'Use this if you signed in on a computer or phone you no longer have, or think someone else may be using your account.',
        'You are signed out everywhere, including here, and need your password and sign-in code to come back.',
      ],
      // auth's sign-out does the work; everywhere=1 ends every session, not just this one.
      action: '/logout',
      fields: { everywhere: '1' },
      button: 'Sign out everywhere',
      danger: true,
      cancelHref: '/admin/settings',
    },
    { layout: 'admin' },
  ),
);

// ---------------------------------------------------------------------------------
// Notifications

/**
 * The Notifications tab: one switch per staff email this person's roles can get
 * (getPreferences already leaves out the kinds their role never receives).
 */
async function renderNotifications(req, res, status = 200) {
  const prefs = await getPreferences(req.user);
  res.status(status);
  return render(res, 'notifications', {
    title: 'Settings: notifications',
    tabs: tabsFor(req.user, 'notifications'),
    kinds: Object.entries(prefs.notify).map(([kind, v]) => ({ kind, label: NOTIFY_KINDS[kind].label, help: NOTIFY_HELP[kind] ?? '', on: v.on, teamInbox: NOTIFY_KINDS[kind].teamInbox })),
  });
}

router.get('/settings/notifications', canUse, (req, res) => renderNotifications(req, res));

// POST /admin/settings/notifications: JSON {kind, on} for one switch (autosave), or the
// whole form. Only kinds this person can see are accepted, so nobody can sign up for an
// email their role is not meant to get. Saved in user_preferences, not audited.
router.post('/settings/notifications', canUse, async (req, res) => {
  const prefs = await getPreferences(req.user);
  const visible = Object.keys(prefs.notify);
  let patch;
  if (req.is('application/json')) {
    // preferences.js: one switch at a time, {kind, on}.
    const { kind, on } = req.body ?? {};
    if (!visible.includes(kind) || typeof on !== 'boolean') throw new HttpError(400, 'invalid_preferences', 'Choose on or off for one of your emails.');
    patch = { [kind]: on };
  } else {
    // The form: every switch you can see, ticked or not.
    patch = Object.fromEntries(visible.map((kind) => [kind, req.body?.[`notify_${kind}`] === '1']));
  }
  await setNotificationPreferences(req.user, patch);
  if (wantsJson(req) || req.is('application/json')) return res.json({ ok: true });
  flash(req, 'success', 'Your email choices are saved.');
  return res.redirect(303, '/admin/settings/notifications');
});

// ---------------------------------------------------------------------------------
// Display

/** The Display tab: text size, high contrast, reduce motion (this person's admin only). */
async function renderDisplay(req, res, errors = {}, status = 200) {
  const prefs = await getPreferences(req.user);
  res.status(status);
  return render(res, 'display', {
    title: 'Settings: display',
    tabs: tabsFor(req.user, 'display'),
    display: prefs.display,
    sizes: TEXT_SIZES.map((key) => ({ key, label: TEXT_SIZE_LABELS[key] ?? key })),
    errors,
  });
}

router.get('/settings/display', canUse, (req, res) => renderDisplay(req, res));

// POST /admin/settings/display: JSON with only the keys that changed (autosave), or the
// whole form (an unticked checkbox sends nothing, so it reads as off). Validation is in
// services/preferences.js; a bad value is a 422 (the page again for the form; for JSON
// the error goes on to the error handler).
router.post('/settings/display', canUse, async (req, res) => {
  const json = req.is('application/json');
  const b = req.body ?? {};
  const values = json
    ? Object.fromEntries(['textSize', 'highContrast', 'reduceMotion'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]))
    : { textSize: b.textSize, highContrast: b.highContrast === '1', reduceMotion: b.reduceMotion === '1' };
  try {
    const display = await setDisplayPreferences(req.user, values);
    if (json || wantsJson(req)) return res.json({ ok: true, display });
    flash(req, 'success', 'Display saved.');
    return res.redirect(303, '/admin/settings/display');
  } catch (err) {
    if (json) throw err;
    const errors = fieldErrors(err);
    if (!errors) throw err;
    return renderDisplay(req, res, errors, 422);
  }
});

// ---------------------------------------------------------------------------------
// Organization (admins)

/** The three switches (R8): each with what must be true before it is turned on. */
const SENDING_SWITCHES = Object.freeze([
  {
    key: 'news_sending_enabled',
    label: 'Send news (quarterly reports)',
    help: 'Turn this on only after SRCA’s sending address has a mailbox and a test email reached a real inbox (the launch checklist). While it is off, a report can only be sent as a test to yourself.',
  },
  {
    key: 'project_updates_enabled',
    label: 'Send project updates',
    help: 'Turn this on only after the same mail checks pass. While it is off, people who ask for updates are recorded, and nothing is sent until it is on.',
  },
  {
    key: 'ai_features_enabled',
    label: 'AI drafting',
    help: 'Turn this on only after the privacy page names Anthropic as a service SRCA uses for drafting and the Claude API key is set. While it is off, a report starts from the template.',
  },
]);

// The three forms on the Organization tab; each POST names its own in the hidden `form`.
const ORG_FORMS = Object.freeze(['inbox', 'replies', 'sending']);

/**
 * The Organization tab. After a refused post, `form` says which card it came from:
 * that card shows the person's values and errors, the other cards the stored settings.
 */
async function renderOrganization(req, res, { values = {}, errors = {}, form = null } = {}, status = 200) {
  const settings = await getSettings();
  res.status(status);
  const pick = (key) => (form && Object.hasOwn(values, key) ? values[key] : settings[key]);
  return render(res, 'organization', {
    title: 'Settings: organization',
    tabs: tabsFor(req.user, 'organization'),
    value: form === 'inbox' ? (values.notification_email ?? '') : (settings.notification_email ?? ''),
    error: form === 'inbox' ? (errors.notification_email ?? errors._form ?? null) : null,
    replies: { autoReply: pick('auto_reply_enabled'), replyWithin: pick('inquiry_response_business_days') },
    // The stored values, posted back as was_<name> (see the POST below).
    was: { autoReply: Boolean(settings.auto_reply_enabled), replyWithin: settings.inquiry_response_business_days },
    switches: SENDING_SWITCHES.map((sw) => ({ ...sw, on: Boolean(pick(sw.key)), was: Boolean(settings[sw.key]) })),
    form,
    errors: form ? errors : {},
  });
}

router.get('/settings/organization', canManage, (req, res) => renderOrganization(req, res));

// A checkbox's value as a boolean ('on', '1' or 'true'; missing is off). A repeated
// field arrives as an array (urlencoded extended:false); its last value counts.
const ticked = (v) => {
  const one = Array.isArray(v) ? v.at(-1) : v;
  return one === 'on' || one === '1' || one === 'true';
};

// The Replies and Sending cards also post each control's value as the page drew it
// (was_<name>), and only what this person changed is written. Without that, a page
// opened before another admin saved would put back the old value of every switch on
// it, silently: turning news sending back on after it was switched off because mail
// was failing, say (house rule 19). A post without was_ fields (a page from before
// this change) writes everything, as before.
const flipped = (b, name) => !Object.hasOwn(b, `was_${name}`) || ticked(b[name]) !== ticked(b[`was_${name}`]);

/**
 * POST /admin/settings/organization (admins). Saves only the card that was sent:
 *   inbox    notification_email (empty = no team inbox);
 *   replies  auto_reply_enabled and inquiry_response_business_days (1-30);
 *   sending  news_sending_enabled, project_updates_enabled, ai_features_enabled.
 * Replies and sending write only the values this person changed from the page they
 * were shown (was_<name>, see flipped). services/settings.js validates each value and
 * audits every change as settings.update.
 * A refused value → 422 with that card's values kept.
 */
router.post('/settings/organization', canManage, async (req, res) => {
  const b = req.body ?? {};
  const raw = Array.isArray(b.form) ? b.form.at(-1) : b.form;
  // An older page without `form` posted only the team inbox.
  const form = ORG_FORMS.includes(raw) ? raw : 'inbox';
  if (form === 'inbox') {
    const value = String(b.notification_email ?? '').trim();
    try {
      await setSettings({ notification_email: value }, req.user, { req });
    } catch (err) {
      const errors = fieldErrors(err);
      if (!errors) throw err;
      return renderOrganization(req, res, { form, values: { notification_email: value.slice(0, 254) }, errors: { notification_email: errors.notification_email ?? Object.values(errors)[0] } }, 422);
    }
    flash(req, 'success', value ? `Team alerts now go to ${value}.` : 'No team inbox: team alerts go only to the people who switched them on.');
    return res.redirect(303, '/admin/settings/organization');
  }
  if (form === 'replies') {
    const autoReply = ticked(b.autoReply);
    const text = String(Array.isArray(b.replyWithin) ? b.replyWithin.at(-1) : (b.replyWithin ?? '')).trim();
    const days = Number(text);
    const values = { auto_reply_enabled: autoReply, inquiry_response_business_days: text };
    if (!/^\d{1,2}$/.test(text) || days < 1 || days > 30) {
      return renderOrganization(req, res, { form, values, errors: { replyWithin: 'Enter a number of working days from 1 to 30.' } }, 422);
    }
    const wasWithin = String(Array.isArray(b.was_replyWithin) ? b.was_replyWithin.at(-1) : (b.was_replyWithin ?? '')).trim();
    const patch = {};
    if (flipped(b, 'autoReply')) patch.auto_reply_enabled = autoReply;
    if (!Object.hasOwn(b, 'was_replyWithin') || wasWithin !== text) patch.inquiry_response_business_days = days;
    const changed = await setSettings(patch, req.user, { req });
    flash(req, changed?.length === 0 ? 'info' : 'success', changed?.length === 0 ? 'Nothing changed.' : 'Replies to forms saved.');
    return res.redirect(303, '/admin/settings/organization#set-replies');
  }
  const patch = Object.fromEntries(SENDING_SWITCHES.filter((sw) => flipped(b, sw.key)).map((sw) => [sw.key, ticked(b[sw.key])]));
  const changed = await setSettings(patch, req.user, { req });
  flash(req, changed?.length === 0 ? 'info' : 'success', changed?.length === 0 ? 'Nothing changed.' : 'Sending and AI switches saved.');
  return res.redirect(303, '/admin/settings/organization#set-sending');
});

// ---------------------------------------------------------------------------------
// Old addresses (301) are answered by the admin shell's redirect table
// (src/admin/redirects/settings.js, MASTER_PLAN §3.2).

export default router;
